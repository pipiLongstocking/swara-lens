"""Reading and writing audio.

mp3 / wav / flac / ogg are read by libsndfile, so no ffmpeg is needed. Anything
else (m4a, aac, ...) falls back to the ffmpeg binary bundled with imageio-ffmpeg.
"""
from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf

from . import SR


def _ffmpeg_read(path: Path, sr: int) -> np.ndarray:
    import imageio_ffmpeg

    exe = imageio_ffmpeg.get_ffmpeg_exe()
    cmd = [exe, "-v", "error", "-nostdin", "-i", str(path),
           "-f", "f32le", "-ac", "2", "-ar", str(sr), "-"]
    out = subprocess.run(cmd, capture_output=True, check=False)
    if out.returncode != 0 or not out.stdout:
        raise RuntimeError(
            f"Could not decode {path.name}: {out.stderr.decode(errors='replace')[:300]}")
    return np.frombuffer(out.stdout, dtype=np.float32).reshape(-1, 2).T.copy()


def load_audio(path: str | Path, sr: int = SR) -> np.ndarray:
    """Return stereo float32 audio shaped [2, samples] at `sr`."""
    path = Path(path)
    try:
        data, file_sr = sf.read(str(path), dtype="float32", always_2d=True)
        y = data.T
    except Exception:
        return _ffmpeg_read(path, sr)

    if y.shape[0] == 1:
        y = np.repeat(y, 2, axis=0)
    elif y.shape[0] > 2:
        y = y[:2]
    if file_sr != sr:
        import librosa

        y = librosa.resample(y, orig_sr=file_sr, target_sr=sr, res_type="soxr_hq")
    return np.ascontiguousarray(y, dtype=np.float32)


def write_flac(path: str | Path, audio: np.ndarray, sr: int = SR) -> None:
    """Write [channels, samples] or [samples] audio as 16-bit FLAC.

    FLAC is lossless and has no encoder padding, so the browser decodes exactly
    the samples the pitch track was computed from.
    """
    audio = np.asarray(audio, dtype=np.float32)
    if audio.ndim == 2:
        audio = audio.T
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak > 0.999:
        audio = audio * (0.999 / peak)
    sf.write(str(path), audio, sr, format="FLAC", subtype="PCM_16")


def tag_title(path: str | Path) -> str | None:
    """"Title · Artist" from the file's own tags, if it has any."""
    try:
        import soundfile as sf

        with sf.SoundFile(str(path)) as f:
            title, artist = (f.title or "").strip(), (f.artist or "").strip()
    except Exception:
        return None
    if not title:
        return None
    return f"{title} · {artist}" if artist else title
