"""openWakeWord scoring and verifier training on real models (P3-04).

Needs the voice extra and the downloaded wake-word models
(`python -m jarvis_sidecar.voice_runtime` fetches them); skipped otherwise.
Speech is synthesised with the local Piper voice, so no microphone is needed.
"""
import io
import wave

import numpy as np
import pytest

pytest.importorskip("openwakeword")
piper = pytest.importorskip("piper")

from jarvis_sidecar.voice_runtime import voices_dir  # noqa: E402
from jarvis_sidecar.wake_runtime import WakeScorer, train_verifier, wake_models_ready  # noqa: E402

MODELS = voices_dir() / "wakeword"
VOICE = voices_dir() / "en_US-amy-medium.onnx"

pytestmark = pytest.mark.skipif(
    not (wake_models_ready(MODELS) and VOICE.exists()),
    reason="wake-word or Piper models not downloaded",
)


def speak(text: str) -> bytes:
    """16 kHz mono int16 PCM of `text`, with half a second of silence either side."""
    voice = piper.PiperVoice.load(str(VOICE))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        voice.synthesize_wav(text, w)
    buf.seek(0)
    with wave.open(buf) as w:
        rate, a = w.getframerate(), np.frombuffer(w.readframes(w.getnframes()), np.int16)
    idx = np.round(np.arange(0, len(a), rate / 16000)).astype(int)
    pad = np.zeros(8000, np.int16)
    return np.concatenate([pad, a[idx[idx < len(a)]], pad]).tobytes()


def test_hey_jarvis_scores_high_and_unrelated_speech_scores_near_zero():
    scorer = WakeScorer(MODELS)
    assert scorer.score_clip(speak("Hey Jarvis")) > 0.9
    assert scorer.score_clip(speak("What is the weather like in Tokyo tomorrow morning?")) < 0.1


def test_streaming_in_odd_sized_pieces_scores_like_one_clip():
    scorer = WakeScorer(MODELS)
    pcm = speak("Hey Jarvis, what time is it?")
    best = 0.0
    for i in range(0, len(pcm), 1000):  # not a multiple of the 1280-sample chunk
        best = max(best, scorer.feed(pcm[i : i + 1000]))
    assert best > 0.9


def test_a_trained_verifier_is_saved_and_loads(tmp_path):
    positives = [speak("Hey Jarvis") for _ in range(3)]
    negatives = [speak("The quick brown fox jumps over the lazy dog."), speak("Please remind me to call my sister.")]
    out = train_verifier(positives, negatives, MODELS, tmp_path)
    assert out.exists() and out.stat().st_size > 1000
    verified = WakeScorer(MODELS, verifier=out)
    assert verified.score_clip(speak("Hey Jarvis")) > 0.5
    assert verified.score_clip(speak("What is the weather like in Tokyo tomorrow morning?")) < 0.1
