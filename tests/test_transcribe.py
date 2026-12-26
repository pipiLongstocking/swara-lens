"""Ornament detection on contours whose content is known by construction."""
import numpy as np

from swaralens.synth import Score, demo_score, DEMO_SA
from swaralens.transcribe import transcribe, zigzag

SA = 60.0


def analyse(score: Score):
    return transcribe(score.contour() + SA)


def swaras(orn):
    return [int(round(p - SA)) for _t, p in orn["anchors"]]


def test_zigzag_finds_reversals_only():
    x = np.concatenate([np.linspace(0, 2, 40), np.linspace(2, 0.5, 40), np.linspace(0.5, 3, 40)])
    assert zigzag(x) == [39, 79] or zigzag(x) == [40, 80] or len(zigzag(x)) == 2


def test_plain_notes_have_no_ornaments():
    r = analyse(Score().rest(0.2).hold(0, 0.5).hold(2, 0.5).hold(4, 0.6).rest(0.2))
    assert [n[2] - 60 for n in r["notes"]] == [0, 2, 4]
    assert r["ornaments"] == []
    assert len(r["phrases"]) == 1


def test_meend():
    r = analyse(Score().rest(0.2).hold(4, 0.5).glide(7, 0.4).hold(7, 0.5).rest(0.2))
    assert [o["type"] for o in r["ornaments"]] == ["meend"]
    assert swaras(r["ornaments"][0]) == [4, 7]
    # a slow slide must not be chopped into fake notes
    assert [n[2] - 60 for n in r["notes"]] == [4, 7]


def test_kan():
    r = analyse(Score().rest(0.2).hold(5, 0.5).hold(9, 0.06).hold(7, 0.6).rest(0.2))
    assert [o["type"] for o in r["ornaments"]] == ["kan"]
    assert swaras(r["ornaments"][0]) == [5, 9, 7]


def test_murki_anchor_sequence():
    r = analyse(Score().rest(0.2).hold(7, 0.5).run([9, 7, 5, 7], 0.07).hold(4, 0.6).rest(0.2))
    assert [o["type"] for o in r["ornaments"]] == ["murki"]
    o = r["ornaments"][0]
    assert swaras(o) == [7, 9, 7, 5, 7, 4]
    assert o["level"] >= 3
    # anchor times are increasing and inside the ornament
    ts = [t for t, _ in o["anchors"]]
    assert ts == sorted(ts) and o["t0"] <= ts[0] and ts[-1] <= o["t1"]


def test_vibrato_is_a_held_note_not_an_ornament():
    r = analyse(Score().rest(0.2).hold(7, 1.5, vib=0.4, rate=5.5).rest(0.2))
    assert r["ornaments"] == []
    assert len(r["notes"]) == 1 and r["notes"][0][2] == 67 and r["notes"][0][4] == 1


def test_andolan_and_gamak():
    slow = analyse(Score().rest(0.2).hold(2, 0.4).osc(2, 0.9, 3.0, 1.4).hold(2, 0.4).rest(0.2))
    assert [o["type"] for o in slow["ornaments"]] == ["andolan"]
    fast = analyse(Score().rest(0.2).hold(2, 0.4).osc(3, 1.5, 6.0, 0.8).hold(4, 0.4).rest(0.2))
    assert [o["type"] for o in fast["ornaments"]] == ["gamak"]


def test_consonant_wobble_is_ignored():
    s = Score().rest(0.2).hold(4, 0.5).hold(1, 0.05).hold(4, 0.5).rest(0.2)
    x = s.contour() + SA
    weak = np.zeros(len(x), dtype=bool)
    dip = np.flatnonzero(np.abs(x - 61) < 1.5)
    weak[dip.min() - 2:dip.max() + 3] = True
    assert [o["type"] for o in transcribe(x)["ornaments"]] == ["kan"]
    r = transcribe(x, weak=weak)
    assert r["ornaments"] == []
    assert [n[2] for n in r["notes"]] == [64, 64]      # same swara, sung twice


def test_long_run_is_harkat_and_ranks_hardest():
    s = (Score().rest(0.2).hold(4, 0.5).run([5, 7, 9, 7, 5, 4, 2, 4, 5, 4], 0.075)
         .hold(2, 0.5).hold(9, 0.06).hold(7, 0.5).rest(0.2))
    r = analyse(s)
    kinds = {o["type"]: o["level"] for o in r["ornaments"]}
    assert set(kinds) == {"harkat", "kan"}
    assert kinds["harkat"] > kinds["kan"]


def test_guide_contours():
    s = Score().rest(0.2).hold(7, 0.5).run([9, 7, 5, 7], 0.07).hold(4, 0.6).rest(0.2)
    x = s.contour() + SA
    r = transcribe(x)
    voiced = ~np.isnan(x)
    for key in ("steps", "plain"):
        c = r[key]
        assert np.array_equal(np.isnan(c), ~voiced)
        assert np.allclose(c[voiced], np.round(c[voiced]))      # only whole swaras
    assert sorted(set(r["plain"][voiced])) == [64, 67]             # skeleton: Pa then Ga
    assert {64, 65, 67, 69} <= set(r["steps"][voiced])             # every touch of the murki


def test_tuning_offset_is_respected():
    s = Score().rest(0.2).hold(0, 0.5).hold(2, 0.5).rest(0.2)
    r = transcribe(s.contour() + SA + 0.3, tuning=0.3)
    assert [n[2] for n in r["notes"]] == [60, 62]
    assert all(abs(n[3]) <= 3 for n in r["notes"])


def test_demo_score_contains_every_ornament_type():
    r = transcribe(demo_score())
    kinds = {o["type"] for o in r["ornaments"]}
    assert {"meend", "kan", "murki", "andolan", "gamak", "harkat"} <= kinds
    assert len(r["phrases"]) == 5


# ---- the drawn line: one swara stays one swara ----------------------------

def _line(r, x):
    """The smooth line and the raw contour where the voice is sounding."""
    v = ~np.isnan(x)
    assert np.array_equal(np.isnan(r["smooth"]), ~v)
    return r["smooth"][v], x[v]


def test_unsteady_held_note_is_one_swara_on_a_flat_line():
    x = Score().rest(0.2).hold(7, 1.6).rest(0.2).contour() + SA
    t = np.arange(len(x)) * 0.005
    # drifting up to a third of a semitone either side, as an untrained held note does
    x = x + 0.25 * np.sin(2 * np.pi * 1.3 * t) + 0.1 * np.sin(2 * np.pi * 3.7 * t + 1)
    r = transcribe(x)
    assert r["ornaments"] == []
    assert [n[2] for n in r["notes"]] == [67]
    line, raw = _line(r, x)
    assert np.ptp(raw) > 0.55                      # the voice really did wander
    assert np.ptp(line[10:-10]) < 0.05 and abs(np.median(line) - 67) < 0.02


def test_vibrato_is_drawn_as_the_swara_it_is_on():
    x = Score().rest(0.2).hold(4, 0.4).hold(7, 1.5, vib=0.5, rate=5.5).rest(0.2).contour() + SA
    r = transcribe(x)
    assert [n[2] for n in r["notes"]] == [64, 67] and r["ornaments"] == []
    line, raw = _line(r, x)
    held = slice(len(line) - 250, len(line) - 20)
    assert np.ptp(raw[held]) > 0.8
    assert np.ptp(line[held]) < 0.08 and abs(np.median(line[held]) - 67) < 0.03


def test_small_pull_towards_a_neighbour_is_not_a_new_swara():
    s = Score().rest(0.2).hold(7, 0.5).hold(7.5, 0.08).hold(7, 0.5).rest(0.2)
    x = s.contour() + SA
    r = transcribe(x)
    assert r["ornaments"] == []
    assert {n[2] for n in r["notes"]} == {67}
    line, _ = _line(r, x)
    assert np.max(np.abs(line - 67)) < 0.15


def test_real_moves_survive_the_smoothing():
    # a slide and a quick touch are melody, not wobble: the line must keep them
    x = Score().rest(0.2).hold(4, 0.5).glide(7, 0.4).hold(7, 0.4).hold(9, 0.06).hold(7, 0.5).rest(0.2).contour() + SA
    r = transcribe(x)
    assert [o["type"] for o in r["ornaments"]] == ["meend", "kan"]
    line, raw = _line(r, x)
    assert line.min() < 64.1 and line.max() > 68.5
    assert np.median(np.abs(line - raw)) < 0.05


def test_narrow_spike_is_removed():
    from swaralens.transcribe import despike
    x = np.full(200, 4.0)
    x[100:104] += np.array([0.9, 1.6, 1.5, 0.7])       # 20 ms: nobody sings that
    assert np.max(np.abs(despike(x, 0.005) - 4.0)) < 0.05
    y = np.full(200, 4.0)
    y[90:110] = 6.0                                     # 100 ms: a real touch
    assert np.max(despike(y, 0.005)) > 5.9


def test_consonant_dip_is_bridged_in_the_line():
    s = Score().rest(0.2).hold(4, 0.5).hold(1, 0.05).hold(4, 0.5).rest(0.2)
    x = s.contour() + SA
    weak = np.zeros(len(x), dtype=bool)
    dip = np.flatnonzero(np.abs(x - 61) < 1.5)
    weak[dip.min() - 2:dip.max() + 3] = True
    line, raw = _line(transcribe(x, weak=weak), x)
    assert raw.min() < 61.5 and line.min() > 63.8
