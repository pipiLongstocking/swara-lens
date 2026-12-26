"""Find the tuning, Sa (tonic) and parent scale of a song.

Sa is a judgement call even for trained ears (relative major / minor share the
same notes), so this returns ranked candidates and the player lets the listener
switch between them with a drone to check by ear.

Evidence used for each of the 12 possible Sa:
  * the key of the backing track (Krumhansl profiles on its chroma),
  * the key implied by which notes the singer holds, and for how long,
  * the notes phrases come to rest on (melodies resolve to Sa, sometimes Pa),
  * how much the singer actually sits on that note.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

_MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
_MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
SARGAM = ["S", "r", "R", "g", "G", "m", "M", "P", "d", "D", "n", "N"]

_SCALES_PATH = Path(__file__).resolve().parent.parent / "web" / "data" / "scales.json"


def load_scales() -> list[dict]:
    return json.loads(_SCALES_PATH.read_text())["scales"]


def tuning_offset(y: np.ndarray, sr: int) -> float:
    """How far the track sits from A440, in semitones, within [-0.5, 0.5)."""
    import librosa

    if not np.any(y):
        return 0.0
    return float(librosa.estimate_tuning(y=y, sr=sr))


def _key_strength(hist: np.ndarray) -> np.ndarray:
    """Best major-or-minor Krumhansl correlation for each candidate tonic."""
    out = np.zeros(12)
    if hist.sum() <= 0:
        return out
    for pc in range(12):
        rolled = np.roll(hist, -pc)
        out[pc] = max(np.corrcoef(rolled, _MAJOR)[0, 1], np.corrcoef(rolled, _MINOR)[0, 1])
    return out


def _unit(x: np.ndarray) -> np.ndarray:
    lo, hi = float(np.min(x)), float(np.max(x))
    return (x - lo) / (hi - lo) if hi - lo > 1e-9 else np.zeros_like(x)


def note_histogram(notes: list[list]) -> np.ndarray:
    """Seconds spent on each of the 12 pitch classes (held notes only)."""
    hist = np.zeros(12)
    for t0, t1, k, *_ in notes:
        hist[k % 12] += t1 - t0
    return hist


def phrase_final_histogram(notes: list[list], phrases: list[list[float]]) -> np.ndarray:
    hist = np.zeros(12)
    if not notes:
        return hist
    ends = np.array([n[1] for n in notes])
    for _p0, p1 in phrases:
        i = int(np.searchsorted(ends, p1 + 1e-6)) - 1
        if i >= 0 and p1 - ends[i] < 0.3:
            t0, t1, k = notes[i][:3]
            hist[k % 12] += min(t1 - t0, 1.5)
    return hist


def backing_chroma(y: np.ndarray, sr: int, tuning: float) -> np.ndarray:
    import librosa

    if not np.any(y):
        return np.zeros(12)
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr, tuning=tuning, hop_length=2048)
    return chroma.mean(axis=1)


def estimate_tonic(notes: list[list], phrases: list[list[float]], midi: np.ndarray,
                   chroma: np.ndarray, tuning: float) -> dict:
    """Rank the 12 pitch classes as Sa. `notes` use the tuned grid (k = semitone)."""
    hist = note_histogram(notes)
    finals = phrase_final_histogram(notes, phrases)
    finals = finals + 0.3 * np.roll(finals, -7)      # resting on Pa points to Sa a fifth below
    presence = hist / hist.sum() if hist.sum() > 0 else hist

    score = (0.35 * _unit(_key_strength(chroma)) + 0.30 * _unit(_key_strength(hist))
             + 0.20 * _unit(finals) + 0.15 * _unit(presence))
    order = np.argsort(-score)
    best = int(order[0])
    conf = float(np.clip((score[order[0]] - score[order[1]]) / max(score[order[0]], 1e-9) * 2.5,
                         0.0, 1.0))

    return {
        "pc": best,
        "midi": round(sa_octave(best, midi, tuning), 3),
        "confidence": round(conf, 2),
        "candidates": [{"pc": int(pc), "score": round(float(score[pc]), 3)} for pc in order[:4]],
    }


def sa_octave(pc: int, midi: np.ndarray, tuning: float) -> float:
    """Pick the octave of Sa so the singing sits in mandra Pa .. taar Pa around it."""
    v = midi[~np.isnan(midi)] - tuning
    if len(v) == 0:
        return 48 + pc + tuning
    med = float(np.median(v))
    cands = []
    for octave in range(1, 7):
        sa = 12 * octave + pc
        coverage = float(np.mean((v >= sa - 5.5) & (v < sa + 19.5)))
        cands.append((coverage, -abs(med - (sa + 6)), sa))
    top = max(c[0] for c in cands)
    # among octaves that cover the singing about equally, take the best centred
    sa = max((c for c in cands if c[0] >= top - 0.02), key=lambda c: c[1])[2]
    return sa + tuning


def describe_scale(hist12: np.ndarray, sa_pc: int, scales: list[dict] | None = None) -> dict:
    """Name the parent scale from seconds-per-pitch-class, given Sa."""
    scales = scales or load_scales()
    rel = np.roll(hist12, -sa_pc)
    share = rel / rel.sum() if rel.sum() > 0 else rel
    used = [i for i in range(12) if share[i] >= 0.025]
    best, best_fit = scales[0], -9.0
    for sc in scales:
        mask = np.zeros(12, dtype=bool)
        mask[sc["semis"]] = True
        fit = float(share[mask].sum() - 1.5 * share[~mask].sum())
        if fit > best_fit + 1e-9:
            best, best_fit = sc, fit
    extra = [i for i in used if i not in best["semis"]]
    return {
        "thaat": best["thaat"], "mela": best["mela"], "western": best["western"],
        "semis": best["semis"], "used": used, "extra": extra,
        "share": [round(float(s), 4) for s in share],
        "fit": round(best_fit, 3),
    }
