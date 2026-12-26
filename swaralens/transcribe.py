"""Turn a pitch contour into notes, ornaments and their anchor points.

Everything here works on the contour alone (no audio), in semitones measured
on the song's own tuning grid, so results do not depend on which note is Sa.

Vocabulary
----------
anchor   a point the melody aims at: either a *plateau* (the pitch rests) or a
         *turn* (the pitch reverses direction). An ornament is fully described
         by the sequence of anchors it passes through.
rest     a plateau long enough to be heard as a held note (>= REST_DUR).
ornament whatever happens between two rests: meend (slide), kan (grace touch),
         andolan / gamak (oscillation), murki (short fast cluster), harkat
         (longer flourish).
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
from numba import njit

from . import HOP
from .pitch import _runs

PLATEAU_BAND = 0.7     # semitones a plateau may span
PLATEAU_DRIFT = 0.45   # max net drift across a plateau (rejects slow glides)
PLATEAU_MIN = 0.06     # seconds
REST_DUR = 0.14        # seconds: plateau long enough to count as a held note
TURN_DELTA = 0.4       # semitones of reversal needed to call a turn
VIBRATO_AMP = 0.75     # semitones either side: wider than this is andolan / gamak
PHRASE_GAP = 0.35      # seconds of silence that separates phrases


@dataclass
class Anchor:
    i0: int                 # first frame (inclusive)
    i1: int                 # last frame (exclusive for plateaus; i0 + 1 for turns)
    p: float                # pitch in semitones on the tuned grid
    kind: str               # P plateau, T turn
    vib: bool = False       # plateau carries vibrato
    osc: int = -1           # id of the oscillation this turn belongs to

    @property
    def mid(self) -> float:
        return 0.5 * (self.i0 + self.i1 - 1)

    def dur(self, hop: float) -> float:
        return (self.i1 - self.i0) * hop


@dataclass
class Oscillation:
    amp: float              # half the typical swing, semitones
    rate: float             # cycles per second
    centre: float           # mean pitch, semitones
    turns: list = field(default_factory=list)   # frame indices of the extremes

    @property
    def is_vibrato(self) -> bool:
        """Narrow and quick: decoration on a held note rather than an ornament."""
        return self.amp <= VIBRATO_AMP and self.rate >= 4.0


# ------------------------------------------------------------------ primitives

def _smooth(x: np.ndarray) -> np.ndarray:
    from scipy.ndimage import median_filter, uniform_filter1d

    if len(x) < 5:
        return x.copy()
    return uniform_filter1d(median_filter(x, size=5, mode="nearest"), size=3, mode="nearest")


@njit(cache=True)
def _plateau_scan(x, band, drift, min_len):
    """Greedy scan for stretches that stay inside `band` without drifting."""
    n = x.shape[0]
    starts = np.empty(n, np.int64)
    ends = np.empty(n, np.int64)
    count = 0
    i = 0
    while i < n:
        lo = x[i]
        hi = x[i]
        j = i + 1
        while j < n:
            v = x[j]
            nlo = v if v < lo else lo
            nhi = v if v > hi else hi
            if nhi - nlo > band:
                break
            lo = nlo
            hi = nhi
            j += 1
        length = j - i
        if length >= min_len:
            third = max(1, length // 3)
            head = np.median(x[i:i + third])
            tail = np.median(x[j - third:j])
            if abs(tail - head) < drift:
                starts[count] = i
                ends[count] = j
                count += 1
                i = j
                continue
        i += 1
    return starts[:count], ends[:count]


def find_plateaus(x: np.ndarray, hop: float) -> list[Anchor]:
    min_len = max(2, int(round(PLATEAU_MIN / hop)))
    starts, ends = _plateau_scan(np.ascontiguousarray(x), PLATEAU_BAND, PLATEAU_DRIFT, min_len)
    out: list[Anchor] = []
    for a, b in zip(starts, ends):
        a, b = int(a), int(b)
        med = float(np.median(x[a:b]))
        # trim the approach / release that the greedy scan swallowed
        while b - a > min_len and abs(x[a] - med) > 0.3:
            a += 1
        while b - a > min_len and abs(x[b - 1] - med) > 0.3:
            b -= 1
        out.append(Anchor(a, b, float(np.median(x[a:b])), "P"))
    return out


def zigzag(x: np.ndarray, delta: float = TURN_DELTA) -> list[int]:
    """Indices where the contour reverses by at least `delta` semitones."""
    n = len(x)
    if n < 3:
        return []
    turns: list[int] = []
    hi = lo = 0
    direction = 0
    for i in range(1, n):
        v = x[i]
        if direction == 0:
            if v > x[hi]:
                hi = i
            if v < x[lo]:
                lo = i
            if x[hi] - v >= delta:
                if hi > 0:
                    turns.append(hi)
                direction, lo = -1, i
            elif v - x[lo] >= delta:
                if lo > 0:
                    turns.append(lo)
                direction, hi = 1, i
        elif direction == 1:
            if v > x[hi]:
                hi = i
            elif x[hi] - v >= delta:
                turns.append(hi)
                direction, lo = -1, i
        else:
            if v < x[lo]:
                lo = i
            elif v - x[lo] >= delta:
                turns.append(lo)
                direction, hi = 1, i
    return turns


def _merge_plateaus(anchors: list[Anchor], x: np.ndarray, hop: float,
                    weak: np.ndarray) -> list[Anchor]:
    """Join neighbouring plateaus on the same swara (straight note + vibrato etc.)."""
    out: list[Anchor] = []
    for a in anchors:
        prev = out[-1] if out else None
        if (prev is not None and prev.kind == "P" and a.kind == "P"
                and round(prev.p) == round(a.p)
                and (a.i0 - prev.i1) * hop <= 0.08
                and not weak[prev.i1:a.i0].any()
                and (a.i0 <= prev.i1
                     or np.all(np.abs(x[prev.i1:a.i0] - round(a.p)) <= 0.75))):
            wa, wb = prev.i1 - prev.i0, a.i1 - a.i0
            prev.p = (prev.p * wa + a.p * wb) / (wa + wb)
            prev.i1 = a.i1
            prev.vib = prev.vib or a.vib
        else:
            out.append(a)
    return out


def _find_oscillations(turns: list[int], x: np.ndarray, hop: float) -> list[Oscillation]:
    """Spot regular up-down swings among the turning points of a run.

    Works on the raw turning points, before plateaus are considered, because a
    slow wide vibrato sits at each extreme long enough to look like two
    alternating held notes.
    """
    out: list[Oscillation] = []
    if len(turns) < 4:
        return out
    idx = np.asarray(turns)
    p = x[idx]
    swings = np.abs(np.diff(p))
    dts = np.diff(idx) * hop
    ok_dt = (dts >= 0.035) & (dts <= 0.30)
    j = 0
    while j < len(swings):
        if not ok_dt[j]:
            j += 1
            continue
        seq = [float(swings[j])]
        k = j + 1
        while k < len(swings) and ok_dt[k]:
            med = float(np.median(seq))
            if not 0.55 * med <= swings[k] <= 1.8 * med:
                break
            centres = (p[j:k + 1] + p[j + 1:k + 2]) / 2
            if np.ptp(centres) > max(0.7, 0.6 * med):
                break
            seq.append(float(swings[k]))
            k += 1
        if k - j >= 3:                      # >= 3 swings, i.e. >= 4 turns
            centres = (p[j:k] + p[j + 1:k + 1]) / 2
            out.append(Oscillation(
                amp=float(np.median(seq)) / 2,
                rate=1.0 / (2 * float(np.median(dts[j:k]))),
                centre=float(np.mean(centres)),
                turns=[int(i) for i in idx[j:k + 1]]))
            j = k
        else:
            j += 1
    return out


def _subtract(plats: list[Anchor], regions: list[tuple[int, int]], x: np.ndarray,
              min_len: int) -> list[Anchor]:
    """Remove `regions` from plateaus, keeping the pieces that are long enough."""
    out: list[Anchor] = []
    for p in plats:
        pieces = [(p.i0, p.i1)]
        for ra, rb in regions:
            nxt = []
            for a, b in pieces:
                if rb <= a or ra >= b:
                    nxt.append((a, b))
                    continue
                if ra - a >= min_len:
                    nxt.append((a, ra))
                if b - rb >= min_len:
                    nxt.append((rb, b))
            pieces = nxt
        for a, b in pieces:
            out.append(p if (a, b) == (p.i0, p.i1)
                       else Anchor(a, b, float(np.median(x[a:b])), "P"))
    return out


def _split_at_weak(plats: list[Anchor], x: np.ndarray, weak: np.ndarray, hop: float
                   ) -> list[Anchor]:
    """Split a plateau where a consonant interrupts it (same swara sung twice)."""
    min_len = max(2, int(round(PLATEAU_MIN / hop)))
    gap = max(2, int(round(0.02 / hop)))
    out: list[Anchor] = []
    for p in plats:
        start = p.i0
        for a, b in _runs(weak[p.i0:p.i1]):
            a, b = a + p.i0, b + p.i0
            if b - a < gap or a - start < min_len or p.i1 - b < min_len:
                continue
            out.append(Anchor(start, a, float(np.median(x[start:a])), "P"))
            start = b
        if start == p.i0:
            out.append(p)
        else:
            out.append(Anchor(start, p.i1, float(np.median(x[start:p.i1])), "P"))
    return out


def run_anchors(x: np.ndarray, hop: float, weak: np.ndarray | None = None
                ) -> tuple[list[Anchor], list[Oscillation]]:
    """All anchors of one voiced run, in time order.

    `weak` marks consonant / onset frames: turns found there are articulation,
    not melody, and are dropped.
    """
    if weak is None:
        weak = np.zeros(len(x), dtype=bool)
    min_len = max(2, int(round(PLATEAU_MIN / hop)))
    turns = [t for t in zigzag(x) if not weak[max(0, t - 2):t + 3].any()]
    oscs = _find_oscillations(turns, x, hop)

    anchors: list[Anchor] = []
    regions: list[tuple[int, int]] = []
    in_osc: set[int] = set()
    wide: list[Oscillation] = []
    for o in oscs:
        in_osc.update(o.turns)
        i0, i1 = o.turns[0], o.turns[-1] + 1
        if o.is_vibrato:
            # a held note with vibrato: one plateau, reaching a quarter cycle
            # past the outermost turns
            ext = int(round(0.25 / o.rate / hop))
            i0, i1 = max(0, i0 - ext), min(len(x), i1 + ext)
            anchors.append(Anchor(i0, i1, o.centre, "P", vib=True))
        else:
            oid = len(wide)
            wide.append(o)
            anchors += [Anchor(t, t + 1, float(x[t]), "T", osc=oid) for t in o.turns]
        regions.append((i0, i1))

    plats = _subtract(find_plateaus(x, hop), regions, x, min_len)
    plats = _split_at_weak(plats, x, weak, hop)
    anchors += plats
    for t in turns:
        if t in in_osc or any(p.i0 - 2 <= t < p.i1 + 2 for p in plats):
            continue
        if any(a <= t < b for a, b in regions):
            continue
        anchors.append(Anchor(t, t + 1, float(x[t]), "T"))
    anchors.sort(key=lambda a: a.i0)
    # overlapping vibrato regions (rare) are clipped so anchors never overlap
    clean: list[Anchor] = []
    for a in anchors:
        if clean and a.i0 < clean[-1].i1:
            if a.kind == "T":
                continue
            a.i0 = clean[-1].i1
            if a.i1 - a.i0 < min_len:
                continue
        clean.append(a)
    return _merge_plateaus(clean, x, hop, weak), wide


# -------------------------------------------------------------------- ornaments

def _difficulty(n_touch: int, dur: float, rng: float) -> tuple[int, float]:
    """1 (a single touch) to 5 (long, fast and wide). Also returns touches/second."""
    rate = n_touch / max(dur, 0.05)
    score = (0.5 * min(1.0, (n_touch - 1) / 6) + 0.3 * min(1.0, rate / 14)
             + 0.2 * min(1.0, rng / 9))
    return int(np.clip(1 + round(4.6 * score), 1, 5)), rate


def _classify(prev: Anchor | None, group: list[Anchor], nxt: Anchor | None,
              oscs: list[Oscillation], hop: float) -> tuple[str, float] | None:
    """Name what happens in `group`, the anchors between two rests."""
    n = len(group)
    if n == 0 and (prev is None or nxt is None):
        return None
    first = prev.i1 - 1 if prev else group[0].i0
    last = nxt.i0 if nxt else group[-1].i1 - 1
    dur = max(hop, (last - first) * hop)
    if n == 0:
        if abs(nxt.p - prev.p) >= 1.5 and dur >= 0.12:
            return "meend", dur
        return None

    osc_ids = [g.osc for g in group if g.osc >= 0]
    if osc_ids and len(osc_ids) >= 0.6 * n:
        o = oscs[max(set(osc_ids), key=osc_ids.count)]
        return ("andolan" if (o.amp <= 1.3 and o.rate < 4.0) else "gamak"), dur

    if n == 1:
        g = group[0]
        if prev is None:
            # a lone dip right after a consonant is the voice settling, not a kan
            return None
        if g.kind == "P":
            return None if g.dur(hop) >= 0.09 else ("kan", dur)
        return ("kan" if dur <= 0.30 else "meend"), dur
    return ("murki" if (n <= 5 and dur <= 0.8) else "harkat"), dur


def _ornaments_for_run(anchors: list[Anchor], oscs: list[Oscillation], offset: int,
                       hop: float, run_end: int, weak: np.ndarray) -> list[dict]:
    out: list[dict] = []
    is_rest = [a.kind == "P" and a.dur(hop) >= REST_DUR for a in anchors]
    min_break = max(2, int(round(0.015 / hop)))
    breaks = [(a, b) for a, b in _runs(weak) if b - a >= min_break]
    prev: Anchor | None = None
    group: list[Anchor] = []

    def flush(nxt: Anchor | None) -> None:
        # an ornament starts from, or lands on, a held note: wobble that floats
        # free of both is an onset or a release, not something to practise
        if prev is None and nxt is None:
            return
        res = _classify(prev, group, nxt, oscs, hop)
        if res is None:
            return
        kind, dur = res
        pts: list[tuple[float, float]] = []
        if prev is not None:
            pts.append((prev.i1 - 1, prev.p))
        pts += [(g.mid, g.p) for g in group]
        if nxt is not None:
            pts.append((nxt.i0, nxt.p))
        ps = [p for _, p in pts]
        rng = max(ps) - min(ps)
        if rng < 0.8 or len(pts) < 2:
            return
        level, rate = _difficulty(max(1, len(group)), dur, rng)
        t0, t1 = pts[0][0], pts[-1][0]
        c0 = max(prev.i0 if prev else 0, t0 - 0.25 / hop)
        c1 = min(nxt.i1 if nxt else run_end, t1 + 0.25 / hop)
        out.append({
            "type": kind,
            "t0": round((offset + t0) * hop, 4),
            "t1": round((offset + t1) * hop, 4),
            "c0": round((offset + c0) * hop, 4),
            "c1": round((offset + c1) * hop, 4),
            "anchors": [[round((offset + i) * hop, 4), round(p, 3)] for i, p in pts],
            "level": level,
            "rate": round(rate, 2),
            "range": round(rng, 2),
        })

    last_end = 0
    for a, rest in zip(anchors, is_rest):
        # a consonant between two anchors ends whatever was going on
        if any(ba < a.i0 and bb > last_end for ba, bb in breaks):
            if group:
                flush(None)
            prev, group = None, []
        if rest:
            flush(a)
            prev, group = a, []
        else:
            group.append(a)
        last_end = a.i1
    if group and not any(bb > last_end for _ba, bb in breaks):
        flush(None)
    return out


def _step_contour(anchors: list[Anchor], n: int, fallback: float) -> np.ndarray:
    """Piecewise-constant contour that jumps from anchor to anchor."""
    out = np.full(n, round(fallback), dtype=np.float64)
    if not anchors:
        return out
    bounds = [0]
    for a, b in zip(anchors[:-1], anchors[1:]):
        bounds.append(int(round(0.5 * ((a.i1 - 1) + b.i0))))
    bounds.append(n)
    for k, a in enumerate(anchors):
        out[bounds[k]:bounds[k + 1]] = round(a.p)
    return out


# ------------------------------------------------------------------------- main

def transcribe(midi: np.ndarray, hop: float = HOP, tuning: float = 0.0,
               weak: np.ndarray | None = None) -> dict:
    """Analyse a cleaned contour (NaN = unvoiced). `weak` flags consonant frames.

    Returns phrases, notes, ornaments, a global anchor list and two simplified
    contours for the guide synth: `steps` (anchor to anchor, crisp notes) and
    `plain` (held notes only, the skeleton of the tune).
    """
    n = len(midi)
    voiced = ~np.isnan(midi)
    if weak is None:
        weak = np.zeros(n, dtype=bool)
    steps = np.full(n, np.nan)
    plain = np.full(n, np.nan)
    notes: list[list] = []
    ornaments: list[dict] = []
    all_anchors: list[list] = []

    runs = _runs(voiced)
    for a, b in runs:
        if b - a < 4:
            continue
        x = _smooth(midi[a:b] - tuning)
        wk = weak[a:b]
        anchors, oscs = run_anchors(x, hop, wk)
        med = float(np.median(x))

        for an in anchors:
            if an.kind == "P":
                k = int(round(an.p))
                notes.append([round((a + an.i0) * hop, 4), round((a + an.i1) * hop, 4), k,
                              int(round((an.p - k) * 100)), 1 if an.vib else 0])
            all_anchors.append([round((a + an.mid) * hop, 4), round(an.p, 3), an.kind,
                                round(an.dur(hop), 4)])
        ornaments += _ornaments_for_run(anchors, oscs, a, hop, b - a, wk)

        steps[a:b] = _step_contour(anchors, b - a, med) + tuning
        held = [an for an in anchors if an.kind == "P" and an.dur(hop) >= 0.09]
        plain[a:b] = _step_contour(held, b - a, med) + tuning

    phrases: list[list[float]] = []
    for a, b in runs:
        t0, t1 = a * hop, b * hop
        if phrases and t0 - phrases[-1][1] < PHRASE_GAP:
            phrases[-1][1] = round(t1, 4)
        else:
            phrases.append([round(t0, 4), round(t1, 4)])
    phrases = [p for p in phrases if p[1] - p[0] >= 0.15]

    ornaments.sort(key=lambda o: o["t0"])
    return {"phrases": phrases, "notes": notes, "ornaments": ornaments,
            "anchors": all_anchors, "steps": steps, "plain": plain}
