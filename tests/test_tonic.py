import numpy as np

from swaralens import tonic as T


def hist_for(semis, sa_pc, weights=None):
    h = np.zeros(12)
    for i, s in enumerate(semis):
        h[(sa_pc + s) % 12] = (weights[i] if weights else 1.0)
    return h


def test_scale_names():
    cases = {"Bilawal": [0, 2, 4, 5, 7, 9, 11], "Kalyan": [0, 2, 4, 6, 7, 9, 11],
             "Kafi": [0, 2, 3, 5, 7, 9, 10], "Asavari": [0, 2, 3, 5, 7, 8, 10],
             "Bhairav": [0, 1, 4, 5, 7, 8, 11], "Todi": [0, 1, 3, 6, 7, 8, 11]}
    for name, semis in cases.items():
        for sa in (0, 5, 10):
            got = T.describe_scale(hist_for(semis, sa), sa)
            assert got["thaat"] == name and got["used"] == semis and got["extra"] == []


def test_accidental_is_reported_not_absorbed():
    h = hist_for([0, 2, 4, 5, 7, 9, 11, 10], 3, [5, 3, 4, 3, 5, 2, 3, 0.9])
    got = T.describe_scale(h, 3)
    assert got["thaat"] == "Bilawal" and got["extra"] == [10]


def test_every_scale_has_seven_notes_with_sa_and_pa():
    for sc in T.load_scales():
        assert len(sc["semis"]) == 7 and sc["semis"][0] == 0 and 7 in sc["semis"]


def test_sa_octave_matches_the_singer():
    low = np.array([45.0, 50, 52, 55, 57, 59, 62])      # male voice around D3
    assert T.sa_octave(2, low, 0.0) == 50
    high = low + 12
    assert T.sa_octave(2, high, 0.0) == 62
    assert abs(T.sa_octave(2, low + 0.2, 0.2) - 50.2) < 1e-9


def test_tonic_prefers_the_resting_note():
    # C major melody that keeps resolving to C, over a C major backing
    notes, t = [], 0.0
    for k, d in [(60, .5), (62, .3), (64, .5), (65, .3), (67, .6), (64, .3), (62, .3), (60, 1.2)] * 4:
        notes.append([t, t + d, k, 0, 0])
        t += d
    phrases = [[i * 4.0, i * 4.0 + 4.0] for i in range(4)]
    chroma = T._MAJOR.copy()
    got = T.estimate_tonic(notes, phrases, np.array([n[2] for n in notes], float), chroma, 0.0)
    assert got["pc"] == 0 and got["midi"] == 60
    assert got["candidates"][0]["pc"] == 0 and len(got["candidates"]) == 4
