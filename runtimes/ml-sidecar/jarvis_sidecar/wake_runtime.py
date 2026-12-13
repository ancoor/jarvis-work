"""openWakeWord scoring and verifier training (P3-04, ADR-0007; machine-only).

Wraps the pretrained ``hey_jarvis`` model so the rest of the sidecar deals in
plain PCM bytes and scores. Everything runs locally; audio is processed in
memory and never sent anywhere. The pure decisions (when to fire, what the
owner's profile holds, how setup proceeds) live in ``wake`` and ``enrollment``.
"""
from __future__ import annotations

import wave
from pathlib import Path
from typing import Optional

from .wake import WAKE_MODEL

CHUNK = 1280  # 80 ms of 16 kHz audio: what openWakeWord scores at a time
SAMPLE_RATE = 16_000
_FEATURE_FILES = ("melspectrogram.onnx", "embedding_model.onnx")


def wake_models_ready(model_dir: Path) -> bool:
    return all((Path(model_dir) / f).exists() for f in (f"{WAKE_MODEL}.onnx", *_FEATURE_FILES))


def ensure_wake_models(model_dir: Path) -> bool:  # pragma: no cover - needs network once
    """Download the wake-word and feature models on first use. False when they
    are unavailable (offline on first run): voice still works, without the wake word."""
    model_dir = Path(model_dir)
    model_dir.mkdir(parents=True, exist_ok=True)
    if wake_models_ready(model_dir):
        return True
    try:
        from openwakeword.utils import download_models

        download_models(["hey_jarvis"], target_directory=str(model_dir))
    except Exception:
        return False
    return wake_models_ready(model_dir)


def _model_kwargs(model_dir: Path) -> dict:
    return dict(
        inference_framework="onnx",
        melspec_model_path=str(Path(model_dir) / "melspectrogram.onnx"),
        embedding_model_path=str(Path(model_dir) / "embedding_model.onnx"),
    )


class WakeScorer:
    """Score streaming 16 kHz mono int16 PCM for "Hey Jarvis". With a trained
    ``verifier`` (voice setup), scores favour the owner's voice."""

    def __init__(self, model_dir: Path, verifier: Optional[Path] = None, verifier_threshold: float = 0.3) -> None:
        import numpy as np
        from openwakeword.model import Model

        self._np = np
        kwargs = _model_kwargs(model_dir)
        if verifier is not None:
            kwargs.update(custom_verifier_models={WAKE_MODEL: str(verifier)}, custom_verifier_threshold=verifier_threshold)
        self._model = Model(wakeword_models=[str(Path(model_dir) / f"{WAKE_MODEL}.onnx")], **kwargs)
        self._buf = np.empty(0, np.int16)

    def reset(self) -> None:
        self._model.reset()
        self._buf = self._np.empty(0, self._np.int16)

    def feed(self, pcm: bytes) -> float:
        """Add audio; return the best score over the complete chunks it finished (0 if none)."""
        np = self._np
        self._buf = np.concatenate([self._buf, np.frombuffer(pcm[: len(pcm) // 2 * 2], np.int16)])
        best = 0.0
        while len(self._buf) >= CHUNK:
            chunk, self._buf = self._buf[:CHUNK], self._buf[CHUNK:]
            scores = self._model.predict(chunk)
            best = max(best, max(scores.values(), default=0.0))
        # The model scores in numpy float32, which json can't serialize (profile and /voice messages).
        return float(best)

    def score_clip(self, pcm: bytes) -> float:
        """Best score for one recorded utterance (padded with silence so the tail is scored)."""
        self.reset()
        silence = bytes(2 * SAMPLE_RATE)
        return self.feed(pcm + silence)


def _write_wav(path: Path, pcm: bytes) -> None:
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SAMPLE_RATE)
        w.writeframes(pcm)


def train_verifier(positives: list[bytes], negatives: list[bytes], model_dir: Path, work_dir: Path, name: str = "verifier.pkl") -> Path:
    """Train the owner's speaker verifier from their "Hey Jarvis" takes (positives)
    and the sentences they read (negatives). Returns the saved file."""
    import openwakeword

    work_dir = Path(work_dir)
    pos_dir, neg_dir = work_dir / "pos", work_dir / "neg"
    pos_dir.mkdir(parents=True, exist_ok=True)
    neg_dir.mkdir(parents=True, exist_ok=True)
    for i, pcm in enumerate(positives):
        _write_wav(pos_dir / f"wake{i}.wav", pcm)
    for i, pcm in enumerate(negatives):
        _write_wav(neg_dir / f"speech{i}.wav", pcm)
    out = Path(model_dir) / name
    # The reference clips are lists of file paths, despite the library's docstring.
    openwakeword.train_custom_verifier(
        positive_reference_clips=sorted(str(p) for p in pos_dir.glob("*.wav")),
        negative_reference_clips=sorted(str(p) for p in neg_dir.glob("*.wav")),
        output_path=str(out),
        model_name=str(Path(model_dir) / f"{WAKE_MODEL}.onnx"),
        **_model_kwargs(model_dir),
    )
    return out
