"""Vocal pitch tracking tuned for fast ornaments.

Two passes:

1. CREPE (the small model, every 10 ms) gives a robust, octave-correct pitch
   and a voicing confidence. It looks at 64 ms of audio per frame, which blurs
   a murki whose notes last 50-80 ms, and its precision is modest.
2. A short-window refinement re-measures each frame with an autocorrelation
   that spans only about three pitch periods (roughly 20 ms for a male voice),
   searching a few semitones around CREPE's answer. That keeps CREPE's
   robustness and recovers the true shape of fast movement, every 5 ms.

On a real vocal stem the small model plus refinement agrees with the large
CREPE model plus refinement on 99.5% of frames (within 50 cents) and is about
eight times faster, so the large model is not used.

Pitch is returned in MIDI note numbers (float), NaN where there is no voice.
"""
from __future__ import annotations

from typing import Callable

import numpy as np
from numba import njit

from . import HOP

Progress = Callable[[float], None]

CREPE_SR = 16000
FMIN, FMAX = 60.0, 1100.0


def hz_to_midi(f: np.ndarray) -> np.ndarray:
    return 69.0 + 12.0 * np.log2(np.maximum(f, 1e-6) / 440.0)


def midi_to_hz(m: np.ndarray) -> np.ndarray:
    return 440.0 * 2.0 ** ((np.asarray(m, dtype=np.float64) - 69.0) / 12.0)


# --------------------------------------------------------------------------- CREPE

def crepe_track(y: np.ndarray, sr: int, hop: float = 2 * HOP,
                progress: Progress | None = None, device: str | None = None,
                model: str = "tiny") -> tuple[np.ndarray, np.ndarray]:
    """Return (f0_hz, periodicity), one value per `hop` seconds."""
    import librosa
    import torch
    import torchcrepe

    progress = progress or (lambda _f: None)
    y16 = librosa.resample(y.astype(np.float32), orig_sr=sr, target_sr=CREPE_SR,
                           res_type="soxr_hq")
    hop_len = int(round(hop * CREPE_SR))
    audio = torch.from_numpy(y16)[None]
    n_frames = 1 + audio.shape[1] // hop_len
    batch = 1024

    def run(dev: str):
        pitches, periods, done = [], [], 0
        with torch.no_grad():
            gen = torchcrepe.preprocess(audio, CREPE_SR, hop_len, batch, dev, True)
            for frames in gen:
                probs = torchcrepe.infer(frames, model, dev, embed=False)
                probs = probs.reshape(1, -1, torchcrepe.PITCH_BINS).transpose(1, 2)
                p, per = torchcrepe.postprocess(probs, FMIN, FMAX,
                                                torchcrepe.decode.viterbi, False, True)
                pitches.append(p.cpu())
                periods.append(per.cpu())
                done += frames.shape[0]
                progress(min(1.0, done / n_frames))
        return torch.cat(pitches, 1)[0].numpy(), torch.cat(periods, 1)[0].numpy()

    if device is None:
        device = "mps" if torch.backends.mps.is_available() else "cpu"
    try:
        f0, per = run(device)
    except Exception:
        if device == "cpu":
            raise
        f0, per = run("cpu")
    return f0.astype(np.float64), per.astype(np.float64)


# ---------------------------------------------------------------- short-window refine

@njit(cache=True)
def _refine_kernel(y, sr, centers, f0, span_semi, periods, min_clarity):
    n = y.shape[0]
    out = f0.copy()
    clarity = np.zeros(f0.shape[0])
    up = 2.0 ** (span_semi / 12.0)
    for i in range(f0.shape[0]):
        f = f0[i]
        if f <= 0.0:
            continue
        period = sr / f
        lo = int(np.floor(period / up))
        hi = int(np.ceil(period * up))
        if lo < 2:
            lo = 2
        w = int(round(periods * period))
        c = centers[i]
        if c - (w + hi) // 2 - 1 < 0 or c + (w + hi) // 2 + 2 >= n:
            continue
        nl = hi - lo + 1
        nsdf = np.zeros(nl)
        for k in range(nl):
            tau = lo + k
            s = c - (w + tau) // 2
            r = 0.0
            m = 0.0
            for j in range(w):
                a = y[s + j]
                b = y[s + j + tau]
                r += a * b
                m += a * a + b * b
            nsdf[k] = 2.0 * r / m if m > 1e-12 else 0.0
        best = -1
        bestv = min_clarity
        for k in range(1, nl - 1):
            v = nsdf[k]
            if v > bestv and v >= nsdf[k - 1] and v >= nsdf[k + 1]:
                bestv = v
                best = k
        if best < 0:
            continue
        a = nsdf[best - 1]
        b = nsdf[best]
        cc = nsdf[best + 1]
        den = a - 2.0 * b + cc
        shift = 0.5 * (a - cc) / den if abs(den) > 1e-12 else 0.0
        if shift > 0.5:
            shift = 0.5
        elif shift < -0.5:
            shift = -0.5
        out[i] = sr / (lo + best + shift)
        clarity[i] = bestv
    return out, clarity


def refine(y: np.ndarray, sr: int, f0: np.ndarray, hop: float = HOP,
           span_semi: float = 3.0, periods: float = 2.0, min_clarity: float = 0.6
           ) -> tuple[np.ndarray, np.ndarray]:
    """Re-measure each voiced frame with a ~3-period autocorrelation window."""
    centers = np.round(np.arange(len(f0)) * hop * sr).astype(np.int64)
    return _refine_kernel(np.ascontiguousarray(y, dtype=np.float64), float(sr), centers,
                          np.ascontiguousarray(f0, dtype=np.float64),
                          float(span_semi), float(periods), float(min_clarity))


# ----------------------------------------------------------------------- helpers

def frame_energy_db(y: np.ndarray, sr: int, n_frames: int, hop: float = HOP,
                    win: float = 0.02) -> np.ndarray:
    """RMS level per frame in dB relative to full scale."""
    w = max(1, int(win * sr))
    sq = np.concatenate([[0.0], np.cumsum(y.astype(np.float64) ** 2)])
    centers = np.round(np.arange(n_frames) * hop * sr).astype(np.int64)
    a = np.clip(centers - w // 2, 0, len(y))
    b = np.clip(centers + w // 2, 0, len(y))
    ms = (sq[b] - sq[a]) / np.maximum(1, b - a)
    return 10.0 * np.log10(np.maximum(ms, 1e-12))


def hiss(y: np.ndarray, sr: int, n_frames: int, hop: float = HOP, win: int = 1024,
         split_hz: float = 3500.0) -> tuple[np.ndarray, np.ndarray]:
    """How much of each frame is hiss rather than voice.

    Returns (share, flatness). `share` is the part of the frame's power above
    `split_hz`: a sung vowel keeps almost all of its power below that, a
    sibilant almost none. `flatness` is the spectral flatness between 300 Hz
    and 8 kHz: near 0 for the harmonics of a voice, high for the broad noise of
    a breath.
    """
    y = np.asarray(y, dtype=np.float32)
    centers = np.round(np.arange(n_frames) * hop * sr).astype(np.int64)
    pad = np.concatenate([np.zeros(win // 2, np.float32), y, np.zeros(win, np.float32)])
    window = np.hanning(win).astype(np.float32)
    freqs = np.fft.rfftfreq(win, 1.0 / sr)
    high = freqs >= split_hz
    body = freqs >= 150.0
    band = (freqs >= 300.0) & (freqs <= 8000.0)
    share = np.zeros(n_frames)
    flat = np.zeros(n_frames)
    offs = np.arange(win)
    for a in range(0, n_frames, 4096):
        c = np.clip(centers[a:a + 4096], 0, len(y))
        frames = pad[c[:, None] + offs[None, :]] * window
        power = np.abs(np.fft.rfft(frames, axis=1)) ** 2 + 1e-12
        share[a:a + len(c)] = power[:, high].sum(axis=1) / power[:, body].sum(axis=1)
        flat[a:a + len(c)] = (np.exp(np.log(power[:, band]).mean(axis=1))
                              / power[:, band].mean(axis=1))
    return share, flat


def drop_hiss(midi: np.ndarray, weak: np.ndarray, share: np.ndarray, flat: np.ndarray,
              hop: float = HOP, max_share: float = 0.3, max_flat: float = 0.2,
              keep_under: float = 0.08, min_island: float = 0.04) -> tuple[np.ndarray, np.ndarray]:
    """Forget pitch that was read off a breath or a sibilant.

    A pitch tracker still reports a pitch on hiss, and it looks like a note. A
    stretch of hiss at either end of a sung run (a breath in, a breath out, a
    leading "s") or longer than `keep_under` is taken out of the contour. A
    shorter one inside a run is an ordinary consonant: it is kept and marked
    weak, so the transcriber draws across it and names nothing on it.
    Returns (midi, weak), both new arrays.
    """
    from scipy.ndimage import median_filter

    midi = midi.copy()
    weak = weak.copy()
    n = min(len(midi), len(share))
    voiced = ~np.isnan(midi[:n])
    hissy = voiced & ((median_filter(share[:n], size=7, mode="nearest") > max_share)
                      | (median_filter(flat[:n], size=7, mode="nearest") > max_flat))
    edge = max(1, int(round(0.02 / hop)))
    for a, b in _runs(hissy):
        if b - a < 2:
            continue
        at_start = not voiced[max(0, a - edge):a].all() or a < edge
        at_end = not voiced[b:b + edge].all() or b + edge > n
        if at_start or at_end or (b - a) * hop >= keep_under:
            lo = a
            hi = b
            while at_start and lo > 0 and voiced[lo - 1]:
                lo -= 1
            while at_end and hi < n and voiced[hi]:
                hi += 1
            midi[lo:hi] = np.nan
        else:
            weak[a:b] = True
    # what is left over in specks was only the edge of the hiss
    for a, b in _runs(~np.isnan(midi)):
        if (b - a) * hop < min_island:
            midi[a:b] = np.nan
    return midi, weak


def drop_faint(midi: np.ndarray, energy_db: np.ndarray, floor_db: float = -30.0) -> np.ndarray:
    """Forget stretches that never come within `floor_db` of the singing level.

    What is left of a note in the reverb, or of another voice far back in the
    mix, still has a pitch, but nobody hears it as a sung swara.
    """
    out = midi.copy()
    n = min(len(out), len(energy_db))
    voiced = ~np.isnan(out[:n])
    if voiced.sum() < 20:
        return out
    ref = np.percentile(energy_db[:n][voiced], 90)
    for a, b in _runs(voiced):
        if energy_db[a:b].max() < ref + floor_db:
            out[a:b] = np.nan
    return out


def _runs(mask: np.ndarray) -> list[tuple[int, int]]:
    """[start, end) index pairs of the True runs in a boolean array."""
    if not mask.any():
        return []
    d = np.diff(np.concatenate([[0], mask.astype(np.int8), [0]]))
    return list(zip(np.flatnonzero(d == 1), np.flatnonzero(d == -1)))


def voicing(conf: np.ndarray, energy_db: np.ndarray, enter: float = 0.5,
            stay: float = 0.3, floor_db: float = -48.0) -> np.ndarray:
    """Hysteresis voicing decision: start on confident frames, hold through dips."""
    from scipy.ndimage import median_filter

    c = median_filter(conf, size=5, mode="nearest")
    loud_ref = np.percentile(energy_db, 95)
    audible = energy_db > max(loud_ref + floor_db, -70.0)
    strong = (c >= enter) & audible
    weak = (c >= stay) & audible
    out = np.zeros(len(c), dtype=bool)
    for a, b in _runs(weak):
        if strong[a:b].any():
            out[a:b] = True
    return out


def bleed_mask(midi: np.ndarray, energy_db: np.ndarray, backing_db: np.ndarray,
               hop: float = HOP, quiet_db: float = 9.0, dominant_db: float = 6.0,
               join: float = 0.15, min_len: float = 0.3) -> np.ndarray:
    """Frames where the "voice" is really an instrument leaking into the vocal stem.

    A separator leaves a faint copy of lead instruments (a flute intro, a
    sarangi interlude) in the vocal stem, and a pitch tracker follows it as
    happily as it follows the singer. Leakage gives itself away twice over: it
    is much quieter than the singing, and it is not the loudest thing in the
    mix at that moment (the instrument itself sits in the backing stem). A
    stretch of pitch is dropped only when both are true, so a soft
    unaccompanied phrase survives.
    """
    voiced = ~np.isnan(midi)
    out = np.zeros(len(midi), dtype=bool)
    if voiced.sum() < 20:
        return out
    ref = np.percentile(energy_db[voiced], 90)
    groups: list[list[int]] = []
    for a, b in _runs(voiced):
        if groups and a - groups[-1][1] < int(join / hop):
            groups[-1][1] = b
        else:
            groups.append([a, b])
    pv = 10.0 ** (energy_db / 10.0)
    pb = 10.0 ** (backing_db / 10.0)
    for a, b in groups:
        level = np.percentile(energy_db[a:b][voiced[a:b]], 90)
        if level >= ref - quiet_db:
            continue
        lead = 10.0 * np.log10(pv[a:b].mean() / (pb[a:b].mean() + 1e-12))
        if lead < dominant_db or (b - a) * hop < min_len:
            out[a:b] = True
    return out


def fix_octaves(midi: np.ndarray, max_len: int = 30) -> np.ndarray:
    """Pull short runs that sit an octave away from their surroundings back in."""
    from scipy.ndimage import median_filter

    out = midi.copy()
    v = ~np.isnan(out)
    if v.sum() < 10:
        return out
    idx = np.flatnonzero(v)
    med = median_filter(out[idx], size=161, mode="nearest")
    d = out[idx] - med
    for sign in (1, -1):
        off = (sign * d > 9.0) & (sign * d < 15.0)
        for a, b in _runs(off):
            if b - a <= max_len:
                out[idx[a:b]] -= 12.0 * sign
    return out


def clean_contour(midi: np.ndarray, hop: float = HOP, min_island: float = 0.04,
                  max_gap: float = 0.05, max_jump: float = 2.5) -> np.ndarray:
    """Drop voiced specks and bridge tiny dropouts (consonants) inside a note."""
    out = midi.copy()
    v = ~np.isnan(out)
    for a, b in _runs(v):
        if (b - a) * hop < min_island:
            out[a:b] = np.nan
    v = ~np.isnan(out)
    for a, b in _runs(~v):
        if a == 0 or b >= len(out):
            continue
        if (b - a) * hop <= max_gap and abs(out[b] - out[a - 1]) <= max_jump:
            out[a:b] = np.interp(np.arange(a, b), [a - 1, b], [out[a - 1], out[b]])
    return out


def smooth_runs(midi: np.ndarray, size: int = 3) -> np.ndarray:
    """Median-filter each voiced run on its own (never across silence)."""
    from scipy.ndimage import median_filter

    out = midi.copy()
    for a, b in _runs(~np.isnan(out)):
        if b - a >= size:
            out[a:b] = median_filter(out[a:b], size=size, mode="nearest")
    return out


def _upsample2(x: np.ndarray) -> np.ndarray:
    """Double the frame rate by linear interpolation (n -> 2n - 1)."""
    out = np.empty(2 * len(x) - 1, dtype=np.float64)
    out[0::2] = x
    out[1::2] = 0.5 * (x[:-1] + x[1:])
    return out


# ------------------------------------------------------------------------- main

def track_pitch(y: np.ndarray, sr: int, hop: float = HOP,
                progress: Progress | None = None, use_refine: bool = True) -> dict:
    """Full pitch analysis of a mono vocal.

    Returns dict with `midi` (NaN = unvoiced), `conf` (0-1) and `energy_db`.
    """
    progress = progress or (lambda _f: None)
    f0c, confc = crepe_track(y, sr, 2 * hop, lambda f: progress(0.85 * f))
    n = 2 * len(f0c) - 1
    conf = _upsample2(confc)
    energy = frame_energy_db(y, sr, n, hop)
    voiced = voicing(conf, energy)
    # interpolate pitch in log-frequency between the coarse frames
    f0 = np.exp(_upsample2(np.log(np.maximum(f0c, 1e-6))))
    # ...but never average across a leap: take the more confident neighbour
    leap = np.abs(np.diff(np.log2(np.maximum(f0c, 1e-6)))) * 12 > 3.0
    f0[1::2] = np.where(leap, np.where(confc[:-1] >= confc[1:], f0c[:-1], f0c[1:]), f0[1::2])

    f0v = np.where(voiced, f0, 0.0)
    clarity = np.where(voiced, 1.0, 0.0)
    if use_refine:
        f0r, clarity = refine(y, sr, f0v, hop)
        # trust the refinement only where it stays close to CREPE (it searches
        # +-3 semitones, so anything near the edge is a failed match)
        ok = (clarity > 0) & (np.abs(12 * np.log2(np.maximum(f0r, 1e-6) /
                                                  np.maximum(f0v, 1e-6))) < 2.8)
        f0v = np.where(ok, f0r, f0v)
        clarity = np.where(ok, clarity, 0.0)
    progress(0.95)

    midi = np.where(voiced, hz_to_midi(np.maximum(f0v, 1e-6)), np.nan)
    midi = fix_octaves(midi)
    midi = clean_contour(midi, hop)
    midi = smooth_runs(midi, 3)
    share, flat = hiss(y, sr, n, hop)
    midi, weak = drop_hiss(midi, weak_frames(energy, clarity, hop), share, flat, hop)
    midi = drop_faint(midi, energy)
    progress(1.0)
    return {"midi": midi, "conf": conf, "clarity": clarity, "energy_db": energy, "weak": weak}


def weak_frames(energy_db: np.ndarray, clarity: np.ndarray, hop: float = HOP,
                dip_db: float = 10.0, min_clarity: float = 0.6) -> np.ndarray:
    """Frames where the voice is not cleanly sounding: consonants and onsets.

    A consonant shows up as a sharp drop in level (relative to the vowels
    within 150 ms either side) or as a loss of periodicity over a few pitch
    periods. Pitch wobbles there are articulation, not ornament, so the
    transcriber ignores them. A sung ornament stays loud and periodic even when
    it moves fast, so it is not affected.
    """
    from scipy.ndimage import maximum_filter1d

    w = max(1, int(round(0.15 / hop)))
    local = maximum_filter1d(energy_db, 2 * w + 1, mode="nearest")
    weak = (energy_db < local - dip_db) | (clarity < min_clarity)
    for a, b in _runs(weak):          # ignore one-frame blips
        if b - a < 2:
            weak[a:b] = False
    return weak
