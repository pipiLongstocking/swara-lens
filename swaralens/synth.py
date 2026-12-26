"""A tiny synthetic singer and backing band.

Used for two things: test signals whose true pitch contour is known exactly,
and the original demo clip that ships with the repo (so nothing copyrighted is
needed to try the app).
"""
from __future__ import annotations

import numpy as np

from . import HOP, SR


class Score:
    """Build a pitch contour (in semitones above Sa) phrase by phrase."""

    def __init__(self, hop: float = HOP):
        self.hop = hop
        self.parts: list[np.ndarray] = []
        self.last: float | None = None

    def _n(self, dur: float) -> int:
        return max(1, int(round(dur / self.hop)))

    def _push(self, x: np.ndarray) -> "Score":
        self.parts.append(np.asarray(x, dtype=np.float64))
        if not np.isnan(x[-1]):
            self.last = float(x[-1])
        return self

    def rest(self, dur: float) -> "Score":
        self.last = None
        self.parts.append(np.full(self._n(dur), np.nan))
        return self

    def hold(self, semi: float, dur: float, vib: float = 0.0, rate: float = 5.5,
             vib_after: float = 0.0) -> "Score":
        """Hold a note; if coming from another note, slide in over 30 ms."""
        n = self._n(dur)
        t = np.arange(n) * self.hop
        x = np.full(n, float(semi))
        if self.last is not None and self.last != semi:
            k = min(n, self._n(0.03))
            ramp = 0.5 - 0.5 * np.cos(np.linspace(0, np.pi, k))
            x[:k] = self.last + (semi - self.last) * ramp
        if vib > 0:
            depth = vib * np.clip((t - vib_after) / 0.15, 0, 1)
            x = x + depth * np.sin(2 * np.pi * rate * (t - vib_after))
        return self._push(x)

    def glide(self, to: float, dur: float) -> "Score":
        """Meend: smooth slide from the current note to `to`."""
        n = self._n(dur)
        start = self.last if self.last is not None else to
        ramp = 0.5 - 0.5 * np.cos(np.linspace(0, np.pi, n))
        return self._push(start + (to - start) * ramp)

    def osc(self, centre: float, amp: float, rate: float, dur: float) -> "Score":
        """Andolan / gamak: swing around `centre`."""
        n = self._n(dur)
        t = np.arange(n) * self.hop
        return self._push(centre + amp * np.sin(2 * np.pi * rate * t))

    def run(self, semis: list[float], each: float) -> "Score":
        """Murki: quick successive notes, each `each` seconds."""
        for s in semis:
            self.hold(s, each)
        return self

    def contour(self) -> np.ndarray:
        return np.concatenate(self.parts)


def render_voice(midi: np.ndarray, hop: float = HOP, sr: int = SR, seed: int = 0) -> np.ndarray:
    """Sing a MIDI contour (NaN = silence) with a simple vowel-like tone."""
    n = int(round(len(midi) * hop * sr))
    t_frames = np.arange(len(midi)) * hop
    t = np.arange(n) / sr
    voiced = ~np.isnan(midi)
    filled = midi.copy()
    if voiced.any():
        idx = np.flatnonzero(voiced)
        filled = np.interp(np.arange(len(midi)), idx, midi[idx])
    f = 440.0 * 2.0 ** ((np.interp(t, t_frames, filled) - 69.0) / 12.0)
    phase = 2 * np.pi * np.cumsum(f) / sr

    y = np.zeros(n)
    for h in range(1, 13):
        # 1/h roll-off with a broad bump near 700 Hz and 1100 Hz ("aa")
        fh = h * f
        gain = (1.0 / h) * (1 + 1.6 * np.exp(-((fh - 700) / 260) ** 2)
                            + 0.9 * np.exp(-((fh - 1150) / 300) ** 2))
        y += np.where(fh < 0.45 * sr, gain, 0.0) * np.sin(h * phase)

    env = np.interp(t, t_frames, voiced.astype(np.float64))
    k = int(0.012 * sr)
    env = np.convolve(env, np.hanning(2 * k + 1) / np.hanning(2 * k + 1).sum(), mode="same")
    rng = np.random.default_rng(seed)
    y = (y + 0.01 * rng.standard_normal(n)) * env
    return (0.28 * y / max(1e-9, np.max(np.abs(y)))).astype(np.float32)


def render_backing(duration: float, sa_midi: float, bpm: float, sr: int = SR,
                   pattern: tuple[int, ...] = (0, 4, 7)) -> np.ndarray:
    """A drone on Sa-Pa, a soft triad pad and a click on every beat. Stereo."""
    n = int(round(duration * sr))
    t = np.arange(n) / sr
    hz = lambda m: 440.0 * 2.0 ** ((m - 69.0) / 12.0)
    y = np.zeros(n)
    for semi, gain in ((-12, 0.5), (-5, 0.3), (0, 0.4)):
        for h, hg in ((1, 1.0), (2, 0.5), (3, 0.35), (4, 0.2)):
            y += gain * hg * np.sin(2 * np.pi * hz(sa_midi + semi) * h * t
                                    + 0.3 * np.sin(2 * np.pi * 0.2 * t + h))
    for semi in pattern:
        y += 0.18 * np.sin(2 * np.pi * hz(sa_midi + 12 + semi) * t)
    y *= 0.12
    beat = 60.0 / bpm
    click_len = int(0.05 * sr)
    tc = np.arange(click_len) / sr
    for i, bt in enumerate(np.arange(0, duration - 0.06, beat)):
        s = int(round(bt * sr))
        strong = i % 4 == 0
        tone = np.sin(2 * np.pi * (95 if strong else 190) * tc) * np.exp(-tc * (40 if strong else 90))
        y[s:s + click_len] += (0.55 if strong else 0.3) * tone
    y = y / max(1e-9, np.max(np.abs(y))) * 0.5
    fade = int(0.05 * sr)
    y[:fade] *= np.linspace(0, 1, fade)
    y[-fade:] *= np.linspace(1, 0, fade)
    return np.stack([y, y]).astype(np.float32)


DEMO_SA = 50.0     # D3
DEMO_BPM = 84.0


def demo_score() -> np.ndarray:
    """An original 25-second phrase in the Bilawal (major) scale.

    Written to contain one clear example of each ornament the app detects.
    Returns the contour in MIDI numbers.
    """
    s = Score()
    s.rest(0.7)
    # phrase 1: plain notes, then a slow meend Ga -> Pa
    s.hold(0, 0.7).hold(2, 0.45).hold(4, 0.7).glide(7, 0.38).hold(7, 0.9, vib=0.22, vib_after=0.3)
    s.rest(0.55)
    # phrase 2: kan (Dha touched on the way into Pa), then a murki down to Ga
    s.hold(5, 0.5).hold(9, 0.06).hold(7, 0.6)
    s.run([9, 7, 5, 7], 0.07).hold(4, 0.9)
    s.rest(0.6)
    # phrase 3: andolan on Re, resolve to Sa
    s.hold(4, 0.45).hold(2, 0.25).osc(2, 0.85, 3.2, 1.25).hold(2, 0.2).hold(0, 1.0)
    s.rest(0.55)
    # phrase 4: gamak run up, a longer harkat, and a long final Sa
    s.hold(0, 0.3).osc(3, 1.6, 6.0, 0.67).hold(4, 0.45)
    s.run([5, 7, 9, 7, 5, 4, 2, 4, 5, 4], 0.075).hold(2, 0.5).glide(0, 0.3)
    s.hold(0, 1.6, vib=0.25, vib_after=0.6)
    s.rest(0.8)
    # phrase 5: upper octave, meend down from taar Sa to Pa
    s.hold(7, 0.4).hold(11, 0.35).hold(12, 0.8).glide(7, 0.5).hold(7, 0.5)
    s.run([9, 7, 4], 0.08).hold(5, 0.3).hold(4, 0.35).hold(2, 0.35).hold(0, 1.8, vib=0.2, vib_after=0.7)
    s.rest(1.0)
    return s.contour() + DEMO_SA


def demo_audio() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(vocals mono, backing stereo, true contour) for the demo clip."""
    contour = demo_score()
    vocals = render_voice(contour)
    backing = render_backing(len(vocals) / SR, DEMO_SA, DEMO_BPM)
    n = min(len(vocals), backing.shape[1])
    return vocals[:n], backing[:, :n], contour
