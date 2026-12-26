"""Vocal / backing separation with Demucs.

`htdemucs_ft` is a bag of four fine-tuned models, one per stem. Only the one
tuned for vocals contributes to the vocal stem, so we run just that model:
same vocal quality as the full bag in about a quarter of the time.
"""
from __future__ import annotations

import os
from typing import Callable

import numpy as np

os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

Progress = Callable[[float], None]


def pick_device() -> str:
    import torch

    if torch.backends.mps.is_available():
        return "mps"
    if torch.cuda.is_available():
        return "cuda"
    return "cpu"


class _ProgressIter:
    """Stands in for tqdm inside demucs.apply so we can report progress."""

    def __init__(self, cb: Progress):
        self.cb = cb

    def tqdm(self, iterable, **_kwargs):
        items = list(iterable)
        total = max(1, len(items))
        for i, item in enumerate(items):
            yield item
            self.cb((i + 1) / total)


def _vocal_models(model):
    """Return [(sub_model, weight)] for the models that feed the vocal stem."""
    vi = model.sources.index("vocals")
    subs = getattr(model, "models", None)
    if subs is None:
        return [(model, 1.0)], vi
    weights = getattr(model, "weights", None)
    picked = []
    for i, sub in enumerate(subs):
        w = float(weights[i][vi]) if weights is not None else 1.0
        if w > 0:
            picked.append((sub, w))
    return picked, vi


def separate(mix: np.ndarray, sr: int, progress: Progress | None = None,
             model_name: str = "htdemucs_ft", device: str | None = None
             ) -> tuple[np.ndarray, np.ndarray]:
    """Split stereo `mix` [2, T] into (vocals [2, T], backing [2, T])."""
    import torch
    import demucs.apply as dapply
    from demucs.pretrained import get_model

    progress = progress or (lambda _f: None)
    model = get_model(model_name)
    if sr != model.samplerate:
        raise ValueError(f"expected {model.samplerate} Hz audio, got {sr}")
    picked, vi = _vocal_models(model)
    total_w = sum(w for _, w in picked)

    wav = torch.from_numpy(mix.astype(np.float32))
    ref = wav.mean(0)
    mean, std = ref.mean(), ref.std().clamp_min(1e-8)
    wav_n = (wav - mean) / std

    def run(dev: str) -> torch.Tensor:
        acc = None
        for k, (sub, w) in enumerate(picked):
            sub.eval()
            hook = _ProgressIter(lambda f, k=k: progress((k + f) / len(picked)))
            real_tqdm = dapply.tqdm
            dapply.tqdm = hook
            try:
                with torch.no_grad():
                    out = dapply.apply_model(sub, wav_n[None], device=dev, shifts=1,
                                             split=True, overlap=0.25, progress=True)[0]
            finally:
                dapply.tqdm = real_tqdm
            part = out[vi].cpu() * w
            acc = part if acc is None else acc + part
            del out
        return acc / total_w

    dev = device or pick_device()
    try:
        voc = run(dev)
    except Exception:
        if dev == "cpu":
            raise
        voc = run("cpu")  # MPS can fail on some ops or run out of memory

    voc = voc * std + mean
    vocals = voc.numpy().astype(np.float32)
    backing = (mix - vocals).astype(np.float32)
    progress(1.0)
    return vocals, backing
