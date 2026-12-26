"""Pitch tracking accuracy on a synthetic voice with a known contour."""
import numpy as np
import pytest

from swaralens import HOP, SR
from swaralens.pitch import track_pitch, clean_contour, fix_octaves
from swaralens.synth import Score, render_voice

SA = 52.0   # E3, a typical male Sa


def errors(score: Score, **kw):
    truth = score.contour() + SA
    got = track_pitch(render_voice(truth), SR, HOP, **kw)["midi"]
    n = min(len(truth), len(got))
    truth, got = truth[:n], got[:n]
    both = ~np.isnan(truth) & ~np.isnan(got)
    # ignore the 30 ms at each end of a note where the synthetic voice fades in
    edge = np.convolve(np.isnan(truth).astype(float), np.ones(13), mode="same") > 0
    both &= ~edge
    return np.abs(got[both] - truth[both]) * 100, both.sum() / max(1, (~np.isnan(truth) & ~edge).sum())


@pytest.fixture(scope="module")
def fast_score():
    return (Score().rest(0.3).hold(7, 0.4).run([9, 7, 5, 7, 9, 11, 9, 7], 0.06).hold(4, 0.4)
            .osc(4, 1.2, 6.5, 0.8).hold(2, 0.3).glide(7, 0.25).hold(7, 0.4).rest(0.3))


def test_steady_notes_within_a_few_cents():
    err, coverage = errors(Score().rest(0.3).hold(0, 0.6).hold(4, 0.6).hold(7, 0.6).hold(12, 0.6).rest(0.3))
    assert coverage > 0.95
    assert np.median(err) < 5
    assert np.percentile(err, 95) < 20


def test_fast_ornaments_are_followed(fast_score):
    err, coverage = errors(fast_score)
    assert coverage > 0.9
    assert np.median(err) < 12
    assert np.percentile(err, 90) < 45       # under half a semitone even mid-murki


def test_short_window_refinement_beats_crepe_alone(fast_score):
    refined, _ = errors(fast_score)
    coarse, _ = errors(fast_score, use_refine=False)
    assert np.percentile(refined, 90) < 0.7 * np.percentile(coarse, 90)
    assert np.mean(refined) < np.mean(coarse)


def test_octave_blips_are_repaired():
    m = np.full(400, 60.0)
    m[200:210] += 12
    assert np.allclose(fix_octaves(m), 60.0)


def test_clean_contour_bridges_consonant_gaps_only():
    m = np.full(200, 60.0)
    m[50:56] = np.nan          # 30 ms dropout inside a note: bridge it
    m[100:140] = np.nan        # 200 ms silence: keep it
    out = clean_contour(m)
    assert not np.isnan(out[50:56]).any()
    assert np.isnan(out[100:140]).all()


def test_bleed_mask_drops_quiet_leakage_but_keeps_soft_solo_voice():
    from swaralens.pitch import bleed_mask

    hop = 0.005
    n = 2000
    midi = np.full(n, np.nan)
    energy = np.full(n, -80.0)
    backing = np.full(n, -30.0)
    midi[100:600] = 60.0          # the singer, loud
    energy[100:600] = -12.0
    midi[800:1100] = 64.0         # an instrument leaking in: quiet, under a loud backing
    energy[800:1100] = -30.0
    backing[800:1100] = -18.0
    midi[1400:1700] = 62.0        # soft singing with nothing else playing
    energy[1400:1700] = -26.0
    backing[1400:1700] = -70.0
    mask = bleed_mask(midi, energy, backing, hop)
    assert mask[800:1100].all()
    assert not mask[100:600].any()
    assert not mask[1400:1700].any()
    assert not mask[:100].any()


# ------------------------------------------------- breaths and sibilants

def _breath(seconds: float, seed: int = 1) -> np.ndarray:
    """Broad noise with no harmonics in it, the way a breath in sounds."""
    rng = np.random.default_rng(seed)
    n = int(seconds * SR)
    return 0.05 * rng.standard_normal(n) * np.hanning(n)


def _sibilant(seconds: float, seed: int = 2) -> np.ndarray:
    """Noise tilted towards the top of the spectrum, like an "s"."""
    rng = np.random.default_rng(seed)
    n = int(seconds * SR)
    return 0.1 * np.diff(rng.standard_normal(n + 2), 2) * np.hanning(n)


def _tone(seconds: float) -> np.ndarray:
    return render_voice(np.full(int(round(seconds / HOP)), SA + 7.0))


def _as_tracked(y: np.ndarray):
    """A tracker that reports the same pitch on every frame, noise included."""
    from swaralens.pitch import drop_hiss, hiss
    n = int(len(y) / SR / HOP)
    share, flat = hiss(y, SR, n, HOP)
    midi, weak = drop_hiss(np.full(n, SA + 7.0), np.zeros(n, dtype=bool), share, flat, HOP)
    return np.arange(n) * HOP, midi, weak


def test_a_breath_between_two_phrases_is_not_pitch():
    t, midi, _weak = _as_tracked(np.concatenate([_tone(0.5), _breath(0.4), _tone(0.5)]))
    assert np.isnan(midi[(t > 0.58) & (t < 0.82)]).all()
    assert not np.isnan(midi[(t > 0.05) & (t < 0.42)]).any()
    assert not np.isnan(midi[(t > 0.98) & (t < 1.35)]).any()


def test_a_sibilant_before_a_note_is_dropped_and_a_short_one_inside_is_only_weak():
    t, midi, weak = _as_tracked(np.concatenate([_sibilant(0.15), _tone(0.5), _sibilant(0.06), _tone(0.5)]))
    assert np.isnan(midi[t < 0.1]).all()                       # the leading "s"
    inside = (t > 0.67) & (t < 0.69)
    assert not np.isnan(midi[inside]).any() and weak[inside].all()
    assert not weak[(t > 0.25) & (t < 0.55)].any()             # the vowel itself is untouched


def test_a_stretch_far_below_the_singing_level_is_dropped():
    from swaralens.pitch import drop_faint
    midi = np.full(400, 60.0)
    midi[200:240] = np.nan
    level = np.full(400, -12.0)
    level[240:] = -50.0
    out = drop_faint(midi, level)
    assert not np.isnan(out[:200]).any() and np.isnan(out[240:]).all()
