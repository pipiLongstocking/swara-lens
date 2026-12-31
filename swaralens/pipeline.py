"""Run the whole analysis on one song and write its bundle.

A bundle is a folder with:
    vocals.flac     isolated voice (mono)
    backing.flac    everything else (stereo)
    analysis.json   pitch (as tracked, and the cleaned line that is drawn), Sa, scale,
                    tempo, notes, ornaments
    meta.json       small summary for the library list
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
import time
from pathlib import Path
from typing import Callable

import numpy as np

from . import HOP, SR, __version__
from . import tonic as tonic_mod
from .audio_io import load_audio, tag_title, write_flac
from .pitch import bleed_mask, drop_faint, drop_hiss, frame_energy_db, hiss, track_pitch
from .rhythm import estimate_beats
from .transcribe import transcribe

Progress = Callable[[str, float], None]

# Bumped whenever notes, ornaments or the drawn line are worked out differently.
# Older bundles are brought up to date from their stored pitch (see `upgrade`).
ANALYSIS_VERSION = 8

# (stage name shown to the user, share of total time)
STAGES = [("Reading audio", 0.02), ("Separating the voice", 0.45),
          ("Tracking pitch", 0.33), ("Finding Sa, beats and ornaments", 0.15),
          ("Saving", 0.05)]


def song_id(path: Path) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", path.stem.lower()).strip("-")[:48].strip("-") or "song"
    digest = hashlib.sha1(path.read_bytes()).hexdigest()[:6]
    return f"{slug}-{digest}"


def nice_title(path: Path) -> str:
    return tag_title(path) or re.sub(r"\s+", " ", path.stem.replace("_", " ")).strip()


def _b64(arr: np.ndarray) -> str:
    return base64.b64encode(np.ascontiguousarray(arr).tobytes()).decode("ascii")


def _pack_midi(m: np.ndarray) -> str:
    """MIDI * 100 as little-endian int16; 0 means unvoiced."""
    return _b64(np.where(np.isnan(m), 0, np.round(m * 100)).astype("<i2"))


def _unpack_midi(text: str) -> np.ndarray:
    m = np.frombuffer(base64.b64decode(text), "<i2").astype(np.float64) / 100
    m[m == 0] = np.nan
    return m


def _melody_fields(tr: dict) -> dict:
    """The parts of an analysis that come from the transcription alone."""
    return {"phrases": tr["phrases"], "notes": tr["notes"], "anchors": tr["anchors"],
            "ornaments": tr["ornaments"]}


def upgrade(bundle: Path) -> bool:
    """Redo notes, ornaments and the drawn line of an older bundle.

    Uses the pitch already stored in it, so it takes a few seconds. The vocal
    track, when it is still in the bundle, is read only to find breaths and
    sibilants in bundles that predate that check. Sa and tempo are left as
    they were. Returns True if it changed.
    """
    path = bundle / "analysis.json"
    analysis = json.loads(path.read_text())
    if analysis.get("version", 1) >= ANALYSIS_VERSION:
        return False
    midi = _unpack_midi(analysis["pitch"]["f0"])
    weak = np.frombuffer(base64.b64decode(analysis["pitch"]["weak"]), np.uint8).astype(bool)
    vocals = bundle / "vocals.flac"
    if analysis.get("version", 1) < 7 and vocals.exists():
        # bundles from before version 7 still carry pitch read off breaths and sibilants
        y = load_audio(vocals, analysis["sr"]).mean(axis=0)
        share, flat = hiss(y, analysis["sr"], len(midi), analysis["hop"])
        midi, weak = drop_hiss(midi, weak, share, flat, analysis["hop"])
        level = np.frombuffer(base64.b64decode(analysis["pitch"]["energy"]), np.uint8)
        midi = drop_faint(midi, level / 255.0 * 70.0 - 70.0)
        analysis["pitch"]["f0"] = _pack_midi(midi)
        analysis["pitch"]["weak"] = _b64(weak.astype(np.uint8))
    tr = transcribe(midi, analysis["hop"], analysis["tuning"] / 100, weak)
    for key in ("smooth", "sticky", "steps", "plain"):
        analysis["pitch"][key] = _pack_midi(tr[key])
    analysis.update(_melody_fields(tr))
    hist = tonic_mod.note_histogram(tr["notes"])
    analysis["pc_seconds"] = [round(float(x), 3) for x in hist]
    analysis["scale"] = tonic_mod.describe_scale(hist, analysis["tonic"]["pc"])
    analysis["version"] = ANALYSIS_VERSION
    analysis["analyser"] = __version__
    path.write_text(json.dumps(analysis, separators=(",", ":")))
    meta_path = bundle / "meta.json"
    if meta_path.exists():
        meta = json.loads(meta_path.read_text())
        meta.update(scale=analysis["scale"]["thaat"], ornaments=len(analysis["ornaments"]))
        meta_path.write_text(json.dumps(meta, indent=1))
    return True


def analyse_stems(vocals: np.ndarray, backing: np.ndarray, sr: int = SR,
                  progress: Callable[[str, float], None] | None = None) -> dict:
    """Everything after separation. `vocals` mono, `backing` [2, T]."""
    import librosa

    report = progress or (lambda _s, _f: None)
    pitch = track_pitch(vocals, sr, HOP, lambda f: report("pitch", f))
    midi = pitch["midi"]
    # forget pitch that is only an instrument leaking into the vocal stem
    backing_db = frame_energy_db(backing.mean(axis=0), sr, len(midi), HOP)
    midi[bleed_mask(midi, pitch["energy_db"][:len(midi)], backing_db, HOP)] = np.nan

    report("notes", 0.0)
    back22 = librosa.resample(backing.mean(axis=0), orig_sr=sr, target_sr=22050,
                              res_type="soxr_hq")
    tuning = tonic_mod.tuning_offset(back22, 22050)
    report("notes", 0.25)
    tr = transcribe(midi, HOP, tuning, pitch["weak"])
    chroma = tonic_mod.backing_chroma(back22, 22050, tuning)
    report("notes", 0.6)
    tonic = tonic_mod.estimate_tonic(tr["notes"], tr["phrases"], midi, chroma, tuning)
    hist = tonic_mod.note_histogram(tr["notes"])
    scale = tonic_mod.describe_scale(hist, tonic["pc"])
    tempo = estimate_beats(back22, 22050)
    report("notes", 1.0)

    voiced = midi[~np.isnan(midi)]
    lo, hi = (np.percentile(voiced, [1, 99]) if len(voiced) else (48.0, 72.0))
    energy = np.clip((pitch["energy_db"] + 70.0) / 70.0, 0, 1)
    n = len(midi)
    return {
        "version": ANALYSIS_VERSION,
        "analyser": __version__,
        "duration": round(len(vocals) / sr, 3),
        "sr": sr,
        "hop": HOP,
        "frames": n,
        "pitch": {
            "f0": _pack_midi(midi),
            "smooth": _pack_midi(tr["smooth"]),
            "sticky": _pack_midi(tr["sticky"]),
            "steps": _pack_midi(tr["steps"]),
            "plain": _pack_midi(tr["plain"]),
            "conf": _b64(np.round(np.clip(pitch["clarity"][:n], 0, 1) * 255).astype(np.uint8)),
            "weak": _b64(pitch["weak"][:n].astype(np.uint8)),
            "energy": _b64(np.round(energy[:n] * 255).astype(np.uint8)),
        },
        "tuning": round(tuning * 100, 1),            # cents away from A440
        "tonic": tonic,
        "pc_seconds": [round(float(x), 3) for x in hist],
        "scale": scale,
        "tempo": tempo,
        "range": [round(float(lo), 2), round(float(hi), 2)],
        **_melody_fields(tr),
    }


def write_bundle(out_dir: Path, vocals: np.ndarray, backing: np.ndarray, analysis: dict,
                 title: str, source_name: str, sid: str) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    write_flac(out_dir / "vocals.flac", vocals)
    write_flac(out_dir / "backing.flac", backing)
    analysis = {"id": sid, "title": title, **analysis}
    (out_dir / "analysis.json").write_text(json.dumps(analysis, separators=(",", ":")))
    sa_pc = analysis["tonic"]["pc"]
    meta = {
        "id": sid, "title": title, "source": source_name,
        "duration": analysis["duration"], "created": int(time.time()),
        "bpm": analysis["tempo"]["bpm"],
        "sa": tonic_mod.NOTE_NAMES[sa_pc], "scale": analysis["scale"]["thaat"],
        "ornaments": len(analysis["ornaments"]),
    }
    (out_dir / "meta.json").write_text(json.dumps(meta, indent=1))
    return meta


def analyse_file(src: str | Path, library: str | Path, progress: Progress | None = None,
                 title: str | None = None, sid: str | None = None) -> dict:
    """Analyse an audio file into `library/<id>/` and return its meta."""
    from .separate import separate

    src = Path(src)
    report = progress or (lambda _s, _f: None)
    starts = np.cumsum([0.0] + [w for _, w in STAGES])

    def stage(i: int):
        return lambda f: report(STAGES[i][0], float(starts[i] + STAGES[i][1] * np.clip(f, 0, 1)))

    stage(0)(0.0)
    mix = load_audio(src, SR)
    sid = sid or song_id(src)
    stage(1)(0.0)
    vocals2, backing = separate(mix, SR, stage(1))
    vocals = vocals2.mean(axis=0)
    del vocals2, mix

    def inner(name: str, f: float) -> None:
        stage(2 if name == "pitch" else 3)(f)

    analysis = analyse_stems(vocals, backing, SR, inner)
    stage(4)(0.0)
    meta = write_bundle(Path(library) / sid, vocals, backing, analysis,
                        title or nice_title(src), src.name, sid)
    stage(4)(1.0)
    return meta
