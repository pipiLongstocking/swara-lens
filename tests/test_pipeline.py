"""End to end on the synthetic demo (everything except Demucs, which needs a real mix)."""
import base64
import json

import numpy as np
import pytest

from swaralens import SR
from swaralens.pipeline import analyse_stems, write_bundle
from swaralens.synth import DEMO_BPM, DEMO_SA, demo_audio


@pytest.fixture(scope="module")
def demo():
    vocals, backing, truth = demo_audio()
    return vocals, backing, truth, analyse_stems(vocals, backing, SR)


def test_finds_sa_scale_and_tempo(demo):
    *_, a = demo
    assert a["tonic"]["pc"] == int(DEMO_SA) % 12            # D
    assert abs(a["tonic"]["midi"] - DEMO_SA) < 0.3
    assert a["scale"]["thaat"] == "Bilawal"
    ratio = a["tempo"]["bpm"] / DEMO_BPM
    assert min(abs(ratio - r) for r in (0.5, 1, 2)) < 0.03
    assert abs(a["tuning"]) < 15


def test_contour_matches_what_was_sung(demo):
    _v, _b, truth, a = demo
    f0 = np.frombuffer(base64.b64decode(a["pitch"]["f0"]), dtype="<i2") / 100.0
    n = min(len(f0), len(truth))
    both = (f0[:n] > 0) & ~np.isnan(truth[:n])
    assert both.mean() > 0.6
    assert np.median(np.abs(f0[:n][both] - truth[:n][both])) < 0.12
    for key in ("steps", "plain", "conf", "energy", "weak"):
        raw = base64.b64decode(a["pitch"][key])
        assert len(raw) == a["frames"] * (2 if key in ("steps", "plain") else 1)


def test_finds_the_ornaments_that_were_written(demo):
    *_, a = demo
    kinds = [o["type"] for o in a["ornaments"]]
    for kind in ("meend", "murki", "andolan", "harkat"):
        assert kind in kinds, kinds
    assert len(a["phrases"]) == 5
    for o in a["ornaments"]:
        assert o["c0"] <= o["t0"] < o["t1"] <= o["c1"] and 1 <= o["level"] <= 5


def test_bundle_files(demo, tmp_path):
    vocals, backing, _t, a = demo
    meta = write_bundle(tmp_path / "x", vocals, backing, a, "Demo", "demo.wav", "x")
    assert meta["sa"] == "D" and meta["scale"] == "Bilawal"
    for name in ("vocals.flac", "backing.flac", "analysis.json", "meta.json"):
        assert (tmp_path / "x" / name).stat().st_size > 100
    back = json.loads((tmp_path / "x" / "analysis.json").read_text())
    assert back["title"] == "Demo" and back["id"] == "x"
