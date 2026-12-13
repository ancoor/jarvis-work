"""Local voice turn-taking + pipeline (spec Module 04).

Two parts:

* ``reduce`` — a pure turn-taking reducer mirroring the TypeScript
  ``@jarvis/voice`` reducer. It governs idle -> listening -> thinking ->
  speaking and barge-in. Pure and audio-free, so it is unit-tested here and the
  shell and sidecar stay in lock-step.
* ``probe`` / ``require_voice_stack`` — whether the audio stack is installed.
  The Pipecat runtime itself is ``voice_runtime`` (ADR-0006), driven by the
  pure ``voice_session.VoiceSessionCore``; its heavy imports are lazy, so the
  sidecar still runs without the voice extra.

Audio never leaves the machine: only recognised text is sent to the backend LLM
(which may be cloud in Free/Paid). STT and TTS are always local.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Literal, Optional

State = Literal["idle", "listening", "thinking", "speaking"]
Effect = Literal[
    "start_capture",
    "stop_capture",
    "begin_generation",
    "cancel_generation",
    "stop_playback",
    "play_error",
]


@dataclass(frozen=True)
class Transition:
    state: State
    effects: tuple[Effect, ...] = ()


def _teardown(state: State) -> tuple[Effect, ...]:
    if state == "listening":
        return ("stop_capture",)
    if state == "thinking":
        return ("cancel_generation",)
    if state == "speaking":
        return ("stop_playback",)
    return ()


def reduce(state: State, event: dict) -> Transition:
    """Pure (state, event) -> next state + effects. ``event`` is a dict with a
    ``type`` key, matching the VoiceEvent wire shape."""
    etype = event.get("type")

    # Uniform handling from any state.
    if etype == "error":
        return Transition("idle", _teardown(state) + ("play_error",))
    if etype == "cancel":
        return Transition("idle", _teardown(state))
    if etype == "barge_in":
        return Transition("listening", _teardown(state) + ("start_capture",))

    if state == "idle":
        if etype == "activate":
            return Transition("listening", ("start_capture",))
        return Transition("idle")

    if state == "listening":
        if etype == "final_transcript":
            if not str(event.get("text", "")).strip():
                return Transition("idle", ("stop_capture",))
            return Transition("thinking", ("stop_capture", "begin_generation"))
        if etype == "sleep":
            return Transition("idle", ("stop_capture",))
        return Transition("listening")

    if state == "thinking":
        if etype == "llm_first_token":
            return Transition("speaking")
        if etype == "llm_done":
            return Transition("idle")
        return Transition("thinking")

    if state == "speaking":
        if etype == "tts_done":
            return Transition("idle")
        return Transition("speaking")

    return Transition(state)


class VoiceUnavailable(RuntimeError):
    """Raised when the local voice stack is not installed on this machine."""


@dataclass
class VoiceConfig:
    stt_model: str = "small"  # faster-whisper size
    tts_voice: str = "en_US-amy-medium"  # Piper voice id
    vad_min_silence_ms: int = 600
    sample_rate: int = 16_000
    language: Optional[str] = None
    wake_word: Optional[str] = None  # None = push-to-talk / hotkey only
    # Keep the mic open while speaking so the user can talk over JARVIS. Off by
    # default: PyAudio has no echo cancellation, so with speakers JARVIS would
    # interrupt itself (ADR-0006). Hotkey barge-in always works.
    barge_in: bool = False
    # Conversation mode: keep listening after a reply until this many seconds
    # of silence, then go back to waiting for the wake word. None = one turn.
    conversation_timeout_s: Optional[float] = 20.0
    missing: list[str] = field(default_factory=list)


def probe(importer=__import__) -> VoiceConfig:
    """Report which voice components are importable, without building anything."""
    cfg = VoiceConfig()
    for mod, label in (("pipecat", "pipecat"), ("faster_whisper", "faster-whisper"), ("piper", "piper-tts"), ("pyaudio", "pyaudio")):
        try:
            importer(mod)
        except ImportError:
            cfg.missing.append(label)
    return cfg


def require_voice_stack(config: VoiceConfig) -> None:
    """Raise VoiceUnavailable, naming what to install, when the probe found gaps.
    The Pipecat runtime (``voice_runtime``, ADR-0006) calls this before
    touching any audio import."""
    if config.missing:
        raise VoiceUnavailable(
            "local voice stack not installed: missing "
            + ", ".join(config.missing)
            + ". Install with: uv sync --extra voice"
        )


_TRACE_FIELDS = ("type", "source", "code")


def trace_line(event: dict, at_ms: float) -> str:
    """One JSONL row of the voice latency trace (P3-08), read by
    ``modules/voice/scripts/voice-latency.ts``. Only timing matters, so the row
    keeps an allow-list of fields: transcript text and error messages are
    dropped, and the trace never records what the user said."""
    safe = {k: v for k, v in event.items() if k in _TRACE_FIELDS}
    return json.dumps({"at": round(at_ms, 3), "event": safe}, separators=(",", ":"))
