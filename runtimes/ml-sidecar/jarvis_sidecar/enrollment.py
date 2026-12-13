"""Voice setup flow (P3-04, ADR-0007). Pure: the runtime records each
utterance (16 kHz mono int16 PCM), measures it (Whisper transcript, wake-word
score) and hands it here; this decides accept or retry and what to ask next.

Sentences check the mic and transcription and become the verifier's negative
examples. "Hey Jarvis" takes become its positive examples and set the owner's
personal wake threshold. Clips stay on this machine.
"""
from __future__ import annotations

import math
import struct
from typing import Optional

SAMPLE_RATE = 16_000
DEFAULT_SENTENCES = (
    "The quick brown fox jumps over the lazy dog.",
    "Please remind me to call my sister tomorrow evening.",
    "What's on my calendar this afternoon?",  # no wake word: these are the "not me calling" examples
)
WAKE_PHRASE = "Hey Jarvis"
WAKE_PHRASES = ("Hey Jarvis", "Jarvis")  # either wakes it; takes alternate so both are learnt
MIN_SENTENCE_S = 1.0
QUIET_DBFS = -45.0
WAKE_ACCEPT_SCORE = 0.3
MAX_ATTEMPTS = 3


def rms_dbfs(pcm: bytes) -> float:
    n = len(pcm) // 2
    if n == 0:
        return -120.0
    samples = struct.unpack(f"<{n}h", pcm[: n * 2])
    rms = math.sqrt(sum(s * s for s in samples) / n)
    return 20 * math.log10(max(rms, 1e-9) / 32768)


def personal_threshold(take_scores: list[float]) -> float:
    """Sit below the owner's weakest accepted take, within safe bounds: never
    so low that noise triggers it, never above what their own takes reach."""
    if not take_scores:
        return 0.5
    # Floor 0.3 = WAKE_ACCEPT_SCORE: a quiet mic (clean audio scores ~1.0, the
    # same words through laptop speakers and mic scored 0.04-0.39) must still be
    # able to trigger. Unrelated speech scores ~0, and the verifier filters further.
    return round(min(max(0.75 * min(take_scores), WAKE_ACCEPT_SCORE), 0.85) + 1e-9, 2)


class EnrollmentFlow:
    def __init__(self, sentences=DEFAULT_SENTENCES, wake_takes: int = 5) -> None:
        self._steps: list[tuple[str, str, int]] = [("sentence", s, 0) for s in sentences]
        self._steps += [("wake", WAKE_PHRASES[i % 2], i + 1) for i in range(wake_takes)]
        self._i = 0
        self._attempts = 0
        self.positives: list[bytes] = []
        self.negatives: list[bytes] = []
        self.wake_scores: list[float] = []
        self.weak_takes = 0
        self.heard: list[str] = []

    @property
    def done(self) -> bool:
        return self._i >= len(self._steps)

    def prompt(self) -> Optional[dict]:
        if self.done:
            return None
        kind, text, take = self._steps[self._i]
        p = {"kind": kind, "text": text, "step": self._i + 1, "total": len(self._steps)}
        if kind == "wake":
            p["take"] = take
        return p

    def on_utterance(self, pcm: bytes, *, transcript: Optional[str], wake_score: float) -> dict:
        if self.done:
            return {"status": "done"}
        kind, phrase, _take = self._steps[self._i]
        seconds = len(pcm) / 2 / SAMPLE_RATE
        heard = (transcript or "").strip()

        reason = None
        if kind == "sentence":
            if seconds < MIN_SENTENCE_S:
                reason = "Please read the whole line, a little longer."
            elif rms_dbfs(pcm) < QUIET_DBFS:
                reason = "That was very quiet. Move closer to the mic or speak up."
        elif wake_score < WAKE_ACCEPT_SCORE:
            reason = f'That didn\'t sound like "{phrase}" to the wake-word model. Try again, clearly.'

        self._attempts += 1
        weak = False
        if reason and not (kind == "wake" and self._attempts >= MAX_ATTEMPTS):
            return {"status": "retry", "reason": reason, "heard": heard}
        if reason:  # a wake take that never scored well: keep it, flag it, move on
            weak = True
            self.weak_takes += 1

        if kind == "sentence":
            self.negatives.append(pcm)
            self.heard.append(heard)
        else:
            self.positives.append(pcm)
            self.wake_scores.append(wake_score)
        self._i += 1
        self._attempts = 0
        result = {"status": "accepted", "heard": heard}
        if weak:
            result["weak"] = True
        return result


class EnrollmentSession:
    """Drives one voice setup over a live session.

    The runtime's recorder hands over each utterance's audio (``on_clip``);
    Whisper's transcript follows ~200 ms later (``on_transcript``), or never if
    it heard nothing (the runtime then calls ``flush``). Wake takes are scored
    by ``score``; when the flow is done, ``train`` runs (off the event loop) and
    reports back through ``trained`` / ``failed``.
    """

    def __init__(self, flow: EnrollmentFlow, *, send, score, train, on_finish) -> None:
        self._flow = flow
        self._send = send
        self._score = score
        self._train = train
        self._on_finish = on_finish
        self._pending: Optional[bytes] = None
        self._active = False

    @property
    def active(self) -> bool:
        return self._active

    def start(self) -> None:
        self._active = True
        self._emit({"status": "prompt", "prompt": self._flow.prompt()})

    def cancel(self) -> None:
        self._active = False
        self._pending = None

    def on_clip(self, pcm: bytes) -> None:
        if not self._active:
            return
        if self._pending is not None:  # the previous clip never got a transcript
            self._judge(self._pending, None)
        self._pending = pcm

    def on_transcript(self, text: str) -> None:
        if self._active and self._pending is not None:
            pcm, self._pending = self._pending, None
            self._judge(pcm, text)

    def flush(self) -> None:
        if self._active and self._pending is not None:
            pcm, self._pending = self._pending, None
            self._judge(pcm, None)

    def trained(self, *, verifier: str, threshold: float) -> None:
        self._active = False
        self._emit({"status": "done", "threshold": threshold, "weak_takes": self._flow.weak_takes})
        self._on_finish({"verifier": verifier, "threshold": threshold})

    def failed(self, message: str) -> None:
        self._active = False
        self._emit({"status": "error", "message": message})

    def _judge(self, pcm: bytes, transcript: Optional[str]) -> None:
        if self._flow.done:
            return
        prompt = self._flow.prompt()
        score = self._score(pcm) if prompt and prompt["kind"] == "wake" else 0.0
        result = self._flow.on_utterance(pcm, transcript=transcript, wake_score=score)
        if self._flow.done:
            self._emit({"status": "training", "result": result})
            self._train(self._flow.positives, self._flow.negatives, self._flow.wake_scores)
        else:
            self._emit({"status": "prompt", "result": result, "prompt": self._flow.prompt()})

    def _emit(self, body: dict) -> None:
        self._send({"enroll": body})
