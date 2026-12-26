"""End to end on the synthetic demo (everything except Demucs, which needs a real mix)."""
import base64
import json

import numpy as np
import pytest

from swaralens import SR
from swaralens.pipeline import analyse_stems, write_bundle
from swaralens.synth import DEMO_BPM, DEMO_SA, demo_audio
from swaralens.transcribe import transcribe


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


def test_smooth_line_is_stored(demo):
    *_, a = demo
    from swaralens.pipeline import ANALYSIS_VERSION
    assert a["version"] == ANALYSIS_VERSION
    raw = np.frombuffer(base64.b64decode(a["pitch"]["f0"]), dtype="<i2")
    smooth = np.frombuffer(base64.b64decode(a["pitch"]["smooth"]), dtype="<i2")
    assert len(smooth) == len(raw) == a["frames"]
    assert np.array_equal(smooth > 0, raw > 0)           # same places, steadier line
    both = raw > 0
    # the line is what was sung: close to the raw pitch, without its jitter
    assert np.median(np.abs(smooth[both] - raw[both])) <= 3
    rough = lambda x: np.abs(np.diff(x[both].astype(float), 2)).mean()
    assert rough(smooth) < 0.75 * rough(raw)


def test_older_bundle_is_upgraded_without_the_audio(demo, tmp_path):
    from swaralens.pipeline import ANALYSIS_VERSION, upgrade
    vocals, backing, _t, a = demo
    write_bundle(tmp_path / "old", vocals, backing, a, "Demo", "demo.wav", "old")
    path = tmp_path / "old" / "analysis.json"
    old = json.loads(path.read_text())
    old["version"] = 1
    del old["pitch"]["smooth"]
    old["notes"], old["ornaments"] = [], []
    path.write_text(json.dumps(old))
    for name in ("vocals.flac", "backing.flac"):
        (tmp_path / "old" / name).unlink()

    assert upgrade(tmp_path / "old") is True
    new = json.loads(path.read_text())
    assert new["version"] == ANALYSIS_VERSION
    # exactly what the note model makes of the pitch stored in the bundle
    unpack = lambda b: np.frombuffer(base64.b64decode(b), dtype="<i2").astype(float)
    f0 = unpack(a["pitch"]["f0"]) / 100
    f0[f0 <= 0] = np.nan
    weak = np.frombuffer(base64.b64decode(a["pitch"]["weak"]), np.uint8).astype(bool)
    want = transcribe(f0, a["hop"], a["tuning"] / 100, weak)
    assert [n[2] for n in new["notes"]] == [n[2] for n in want["notes"]]
    assert [o["type"] for o in new["ornaments"]] == [o["type"] for o in want["ornaments"]]
    # and, the stored pitch being rounded to a cent, all but the same as a fresh analysis
    was, now = unpack(a["pitch"]["smooth"]), unpack(new["pitch"]["smooth"])
    assert np.array_equal(was > 0, now > 0)
    assert np.median(np.abs(was - now)) <= 1 and np.percentile(np.abs(was - now), 95) <= 5
    assert abs(len(new["notes"]) - len(a["notes"])) <= 2
    assert {o["type"] for o in new["ornaments"]} == {o["type"] for o in a["ornaments"]}
    assert new["tonic"] == a["tonic"] and new["tempo"] == a["tempo"]
    assert json.loads((tmp_path / "old" / "meta.json").read_text())["ornaments"] == len(new["ornaments"])
    assert upgrade(tmp_path / "old") is False            # nothing left to do
