"""Tempo and beat positions from the backing track."""
from __future__ import annotations

import numpy as np


def estimate_beats(y: np.ndarray, sr: int) -> dict:
    """Return {'bpm', 'beats' (seconds), 'confidence' 0-1}.

    Beat trackers often lock on to half or double the felt tempo, so the player
    offers a one-click halve / double. `confidence` says how much stronger the
    onsets are on the beats than off them.
    """
    import librosa

    if not np.any(y):
        return {"bpm": 0.0, "beats": [], "confidence": 0.0}
    hop = 512
    env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
    tempo, frames = librosa.beat.beat_track(onset_envelope=env, sr=sr, hop_length=hop,
                                            tightness=100)
    frames = np.asarray(frames, dtype=int)
    if len(frames) < 4:
        return {"bpm": float(np.atleast_1d(tempo)[0]), "beats": [], "confidence": 0.0}
    times = librosa.frames_to_time(frames, sr=sr, hop_length=hop)
    bpm = 60.0 / float(np.median(np.diff(times)))
    on = float(np.mean(env[np.clip(frames, 0, len(env) - 1)]))
    conf = float(np.clip((on / (float(np.mean(env)) + 1e-9) - 1.0) / 2.0, 0.0, 1.0))
    return {"bpm": round(bpm, 2), "beats": [round(float(t), 4) for t in times],
            "confidence": round(conf, 2)}
