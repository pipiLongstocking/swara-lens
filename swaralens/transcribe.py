"""Turn a pitch contour into notes, ornaments and their anchor points.

Everything here works on the contour alone (no audio), in semitones measured
on the song's own tuning grid, so results do not depend on which note is Sa.

Vocabulary
----------
swara    the voice counts as staying on a swara until it has moved STAY
         semitones away from it. Vibrato, wobble and small pulls towards a
         neighbour are therefore part of the swara they decorate, not notes
         of their own.
anchor   a point the melody aims at: either a *plateau* (the voice settles on
         a swara) or a *turn* (it reaches a swara and comes straight back).
         An ornament is fully described by the anchors it passes through.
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

STAY = 0.7             # semitones the voice must move before it has left a swara
DEAD = 0.45            # wobble this close to a held swara is drawn as a flat line
FLAT_BAND = 0.5        # semitones a settled stretch may span
FLAT_DRIFT = 0.3       # max net drift across it (rejects slow glides)
NOTE_MIN = 0.04        # seconds the voice must settle for a swara to be a note
EDGE_MIN = 0.10        # ... at the start or end of a syllable (scoops, fall-offs)
ALONE_MIN = 0.06       # ... when it is the whole syllable
SOFT_MIN = 0.15        # a weak stretch this long is soft singing, not a consonant
REST_DUR = 0.14        # seconds: plateau long enough to count as a held note
TOUCH_MIN = 0.025      # seconds a turn must last
SPIKE_WIDTH = 0.04     # seconds: an out-and-back narrower than this is not sung
SPIKE_HEIGHT = 0.6     # semitones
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


def despike(x: np.ndarray, hop: float) -> np.ndarray:
    """Bridge out-and-back jumps too quick for a voice to have sung them.

    These are consonants and tracking slips. Only the spike itself is replaced,
    so fast but real ornaments keep their full height.
    """
    from scipy.signal import find_peaks, peak_widths

    x = x.copy()
    width = SPIKE_WIDTH / hop
    for _ in range(2):
        found = False
        for sign in (1.0, -1.0):
            y = sign * x
            peaks, _props = find_peaks(y, prominence=SPIKE_HEIGHT, width=(None, width),
                                       rel_height=0.5)
            if not len(peaks):
                continue
            found = True
            _w, _h, left, right = peak_widths(y, peaks, rel_height=0.9)
            for lo, hi in zip(left, right):
                i0, i1 = max(0, int(np.floor(lo))), min(len(x) - 1, int(np.ceil(hi)))
                if i1 - i0 >= 2:
                    x[i0:i1 + 1] = np.linspace(x[i0], x[i1], i1 - i0 + 1)
        if not found:
            break
    return x


@njit(cache=True)
def _quantise(x, stay):
    """Nearest swara with hysteresis: it changes only once the voice is `stay` away."""
    n = x.shape[0]
    q = np.empty(n, np.int64)
    k = np.floor(x[0] + 0.5)
    for i in range(n):
        if abs(x[i] - k) >= stay:
            k = np.floor(x[i] + 0.5)
        q[i] = int(k)
    return q


def _dead_zone(d: np.ndarray) -> np.ndarray:
    """Squash deviations under DEAD to zero, leave those over STAY alone."""
    a = np.abs(d)
    mid = (a - DEAD) * STAY / (STAY - DEAD)
    return np.sign(d) * np.where(a <= DEAD, 0.0, np.where(a >= STAY, a, mid))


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


def _flat_core(x: np.ndarray, hop: float) -> tuple[int, int] | None:
    """Longest stretch of `x` where the voice sits still, if there is one."""
    min_len = max(2, int(round(NOTE_MIN / hop)))
    if len(x) < min_len:
        return None
    starts, ends = _plateau_scan(np.ascontiguousarray(x), FLAT_BAND, FLAT_DRIFT, min_len)
    if not len(starts):
        return None
    j = int(np.argmax(ends - starts))
    return int(starts[j]), int(ends[j])


def _flatten_vibrato(xq: np.ndarray, x: np.ndarray, o: Oscillation, hop: float
                     ) -> tuple[int, int]:
    """Replace a vibrato by the line it swings around. Returns the span changed."""
    t = np.asarray(o.turns)
    p = x[t]
    ext = int(round(0.25 / o.rate / hop))
    i0, i1 = max(0, int(t[0]) - ext), min(len(x), int(t[-1]) + ext + 1)
    xq[i0:i1] = np.interp(np.arange(i0, i1), (t[:-1] + t[1:]) / 2, (p[:-1] + p[1:]) / 2)
    return i0, i1


def _syllables(weak: np.ndarray, n: int, hop: float) -> tuple[list, list]:
    """Stretches of a run between consonants, and the consonants themselves.

    A long weak stretch is quiet or breathy singing rather than a consonant, so
    it is a syllable of its own.
    """
    min_break = max(2, int(round(0.02 / hop)))
    out, breaks, s = [], [], 0
    for a, b in _runs(weak):
        if b - a < min_break:
            continue
        if a > s:
            out.append((s, a))
        if (b - a) * hop >= SOFT_MIN:
            out.append((a, b))
        else:
            breaks.append((a, b))
        s = b
    if s < n:
        out.append((s, n))
    return out, breaks


def run_anchors(x: np.ndarray, hop: float, weak: np.ndarray | None = None
                ) -> tuple[list[Anchor], list[Oscillation], np.ndarray]:
    """All anchors of one voiced run, in time order, and the line to draw for it.

    `x` is the despiked contour. `weak` marks consonant / onset frames: a run
    is cut into syllables there, and turns found there are articulation, not
    melody.

    The drawn line is `x` with everything that is not melody taken out: held
    swaras are flat, vibrato is gone, consonants are bridged. Slides, turns and
    wide oscillations keep their real shape.
    """
    n = len(x)
    if weak is None:
        weak = np.zeros(n, dtype=bool)
    turns = [t for t in zigzag(x) if not weak[max(0, t - 2):t + 3].any()]
    xq = x.copy()                         # the contour with vibrato removed
    vib = np.zeros(n, dtype=bool)
    wide: list[Oscillation] = []
    spans: list[tuple[int, int, int]] = []
    for o in _find_oscillations(turns, x, hop):
        if o.amp <= VIBRATO_AMP:
            i0, i1 = _flatten_vibrato(xq, x, o, hop)
            vib[i0:i1] = True
        else:
            spans.append((o.turns[0], o.turns[-1], len(wide)))
            wide.append(o)

    def osc_at(i: float) -> int:
        return next((oid for a, b, oid in spans if a - 2 <= i <= b + 2), -1)

    anchors: list[Anchor] = []
    show = xq.copy()
    min_touch = max(2, int(round(TOUCH_MIN / hop)))
    syllables, breaks = _syllables(weak, n, hop)
    bridge = np.zeros(n, dtype=bool)      # not melody: drawn as a straight join
    for a, b in breaks:
        bridge[a:b] = True
    for s, e in syllables:
        if e - s < 4:
            bridge[s:e] = 0 < s and e < n
            continue
        found = len(anchors)
        fate = []                         # per segment: kept, passing, or not melody
        q = _quantise(np.ascontiguousarray(xq[s:e]), STAY)
        cuts = [0, *(np.flatnonzero(np.diff(q)) + 1).tolist(), e - s]
        segs = [(s + cuts[i], s + cuts[i + 1], int(q[cuts[i]])) for i in range(len(cuts) - 1)]
        for j, (a, b, k) in enumerate(segs):
            dur = (b - a) * hop
            seg = xq[a:b]
            core = _flat_core(seg, hop)
            first, last = j == 0, j == len(segs) - 1
            net = abs(seg[-1] - seg[0])
            wanders = float(np.abs(np.diff(seg)).sum()) > 1.4 * net + 0.1
            peak = (not first and not last
                    and (segs[j - 1][2] - k) * (segs[j + 1][2] - k) > 0)
            if first or last:
                # the voice scooping into a note or falling off it is not a swara
                note = ((core is not None and dur >= (ALONE_MIN if first and last else EDGE_MIN))
                        or (dur >= REST_DUR and wanders))
            elif peak:
                note = core is not None or dur >= REST_DUR
            else:
                # passing through on the way somewhere else
                note = core is not None or (dur >= REST_DUR and wanders)
            oid = osc_at(0.5 * (a + b - 1))
            if note:
                m = float(np.median(seg[core[0]:core[1]] if core else seg))
                near = np.flatnonzero(np.abs(seg - m) <= FLAT_BAND)
                i0, i1 = a + int(near[0]), a + int(near[-1]) + 1
                anchors.append(Anchor(i0, i1, m, "P", vib=bool(vib[i0:i1].mean() >= 0.4),
                                      osc=oid))
                if oid < 0:
                    show[a:b] = round(m) + _dead_zone(seg - m)
                fate.append("kept")
            elif peak:
                raw = x[a:b]
                t = a + int(np.argmax(raw) if segs[j - 1][2] < k else np.argmin(raw))
                if b - a >= min_touch and not weak[max(0, t - 2):t + 3].any():
                    anchors.append(Anchor(t, t + 1, float(x[t]), "T", osc=oid))
                    fate.append("kept")
                else:
                    fate.append("noise")  # a dip on a consonant, or too brief to be sung
            elif (first and a > 0) or (last and b < n):
                fate.append("noise")      # the voice settling next to a consonant
            else:
                fate.append("passing")
        if len(anchors) == found and 0 < s and e < n:
            bridge[s:e] = True            # a blip between consonants with no swara in it
        # what is not melody is bridged, together with the way into and out of it
        for j, f in enumerate(fate):
            if f != "noise":
                continue
            lo = hi = j
            while lo > 0 and fate[lo - 1] == "passing":
                lo -= 1
            while hi < len(fate) - 1 and fate[hi + 1] == "passing":
                hi += 1
            bridge[segs[lo][0]:segs[hi][1]] = True

    # a consonant is not pitch: draw straight across it
    for a, b in _runs(bridge):
        if a > 0 and b < n:
            show[a:b] = np.linspace(show[a - 1], show[b], b - a + 2)[1:-1]
    if n >= 5:
        from scipy.ndimage import gaussian_filter1d
        show = gaussian_filter1d(show, 1.6, mode="nearest")
    return _merge_same(anchors, x, hop, weak), wide, show


def _merge_same(anchors: list[Anchor], x: np.ndarray, hop: float, weak: np.ndarray
                ) -> list[Anchor]:
    """Join plateaus on the same swara that nothing but a discarded blip separates."""
    out: list[Anchor] = []
    for a in anchors:
        prev = out[-1] if out else None
        if (prev is not None and prev.kind == "P" and a.kind == "P"
                and round(prev.p) == round(a.p)
                and (a.i0 - prev.i1) * hop <= 0.1
                and not weak[prev.i1:a.i0].any()):
            wa, wb = prev.i1 - prev.i0, a.i1 - a.i0
            prev.p = (prev.p * wa + a.p * wb) / (wa + wb)
            prev.i1 = a.i1
            prev.vib = prev.vib or a.vib
        else:
            out.append(a)
    return out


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
        pts = [pt for i, pt in enumerate(pts)
               if i == 0 or round(pt[1]) != round(pts[i - 1][1])]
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

    Returns phrases, notes, ornaments, a global anchor list, `smooth` (the line
    to draw: the melody without vibrato, wobble or consonants) and two
    simplified contours for the guide synth: `steps` (anchor to anchor, crisp
    notes) and `plain` (held notes only, the skeleton of the tune).
    """
    n = len(midi)
    voiced = ~np.isnan(midi)
    if weak is None:
        weak = np.zeros(n, dtype=bool)
    steps = np.full(n, np.nan)
    plain = np.full(n, np.nan)
    smooth = np.full(n, np.nan)
    notes: list[list] = []
    ornaments: list[dict] = []
    all_anchors: list[list] = []

    runs = _runs(voiced)
    for a, b in runs:
        if b - a < 4:
            continue
        x = despike(_smooth(midi[a:b] - tuning), hop)
        wk = weak[a:b]
        anchors, oscs, show = run_anchors(x, hop, wk)
        smooth[a:b] = show + tuning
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
            "anchors": all_anchors, "smooth": smooth, "steps": steps, "plain": plain}
