"""Sidecar voice session core (ADR-0006, spec Module 04).

The sidecar owns the audio; this class owns the turn. Inputs:

* ``on_event`` - a VoiceEvent from the shell (activate, cancel, sleep, barge_in).
* ``on_frame`` - a Pipecat frame name from the running pipeline (VAD, STT,
  bot audio), mapped to a VoiceEvent only when it means something in the
  current state.
* ``on_command`` - ``speak`` / ``speak_end`` from the shell, streaming the
  backend's reply into TTS.

Every event goes through the shared reducer (``voice.reduce``). Audio effects
are applied to an ``AudioPort``, the shell gets ``{state, effects, event}``,
and the event is traced at the moment it happens (P3-08). No Pipecat imports:
the runtime adapts Pipecat to the port, and the logic here is unit-tested.
"""
from __future__ import annotations

import time
from typing import Callable, Optional, Protocol

from .pocket import DEFAULT_MODEL, DEFAULT_VOICE, ENGINES, MODEL_IDS, POCKET_VOICES
from .voice import reduce, trace_line


# Pipecat frame kinds the runtime reports to ``on_frame``. One list, here, so
# the taps and the mapping can't drift. Upstream of TTS: what the user did.
# After the output transport: what actually reached the speaker.
INPUT_FRAMES = frozenset({
    "VADUserStartedSpeakingFrame",
    "VADUserStoppedSpeakingFrame",
    "InterimTranscriptionFrame",
    "TranscriptionFrame",
})
OUTPUT_FRAMES = frozenset({
    "BotStartedSpeakingFrame",
    "BotStoppedSpeakingFrame",
    "LLMFullResponseEndFrame",
})
# Shell -> sidecar messages that are commands (not VoiceEvents).
COMMANDS = frozenset({"speak", "speak_end", "set_wake_word", "set_dnd", "set_interrupt", "enroll_start", "enroll_cancel", "set_tts", "tts_sample"})
# Errors travel upstream in Pipecat; the runtime taps them in both directions.
ERROR_FRAMES = frozenset({"ErrorFrame", "FatalErrorFrame"})


class AudioPort(Protocol):
    def set_mic(self, open_: bool) -> None: ...
    def speak(self, text: str) -> None: ...
    def end_speech(self) -> None: ...
    def interrupt(self) -> None: ...


class SamplePlayer(Protocol):
    """Plays one fixed sentence in a chosen Pocket voice (the sidecar owns the speaker)."""

    def play(self, model: str, voice: str, on_status: Callable[..., None]) -> None: ...
    def stop(self) -> None: ...


class VoiceSessionCore:
    def __init__(
        self,
        audio: AudioPort,
        send: Callable[[dict], None],
        *,
        barge_in: bool = False,
        barge_confirm_s: float = 0.0,
        conversation_timeout_s: Optional[float] = None,
        clock: Callable[[], float] = time.monotonic,
        trace: Optional[Callable[[str], None]] = None,
    ) -> None:
        self._audio = audio
        self._send = send
        self._barge_in = barge_in
        # Talking over JARVIS counts only after this much sustained speech, so a
        # click or a short echo blip doesn't cut it off. 0 = immediately.
        self._barge_confirm_s = barge_confirm_s
        self._barge_since: Optional[float] = None
        # Conversation mode: after a reply, keep listening without a wake word
        # until this many seconds pass with nobody speaking. None = one-shot.
        self._conv_timeout = conversation_timeout_s
        self._in_conversation = False
        self._listen_since = 0.0
        self._hearing = False
        self._clock = clock
        self._trace = trace
        self.state = "idle"
        self._mic_open = False
        self._reset_reply()
        # Wake word (P3-04) and voice setup (ADR-0007). The runtime attaches an
        # enroller and a profile hook; without them setup reports unavailable.
        self.wake_enabled = False
        self.dnd = False  # do not disturb: the wake word is ignored (hotkey still works)
        self.enroller = None
        self.on_profile_change: Optional[Callable[[dict], None]] = None
        self._enrolling = False
        # Speaking voice (Pocket setup). ``_tts_saved`` is the owner's choice
        # (persisted via ``on_tts_change``); ``_tts_applied`` is what the running
        # pipeline speaks with. They differ while a switch waits for idle, and
        # after a fallback to Piper (the saved choice is never overwritten by a failure).
        self._tts_saved = ("piper", DEFAULT_MODEL, DEFAULT_VOICE)
        self._tts_applied = ("piper", DEFAULT_MODEL, DEFAULT_VOICE)
        self._tts_fallback: Optional[str] = None
        self.on_tts_change: Optional[Callable[[dict], None]] = None
        self.on_tts_apply: Optional[Callable[[str, str, str], None]] = None
        self.sample_player: Optional[SamplePlayer] = None

    # ------------------------------------------------------------- inputs

    def on_event(self, event: dict) -> None:
        if self._trace:
            self._trace(trace_line(event, self._clock() * 1000))
        prev = self.state
        t = reduce(self.state, event)
        self.state = t.state
        etype = event.get("type")
        if etype in ("cancel", "sleep", "error"):
            self._in_conversation = False
        if etype == "activate" and prev == "idle":
            self._in_conversation = self._conv_timeout is not None
            self._listen_since = self._clock()
        if etype in ("vad_speech_start", "barge_in"):
            self._hearing = True
        elif t.state != "listening" or etype == "vad_speech_end":
            self._hearing = False
        if t.state != "speaking":
            self._barge_since = None
        for effect in t.effects:
            if effect == "stop_playback":
                self._audio.interrupt()
            if effect in ("stop_playback", "cancel_generation", "begin_generation"):
                self._reset_reply()
        self._sync_mic()
        if prev == "idle" and t.state != "idle":
            self._stop_sample()
        self._send({"state": t.state, "effects": list(t.effects), "event": event})
        if t.state == "idle" and self._tts_pending():
            self._apply_tts()
            self._send({"profile": {"tts": self.tts_message()}})
        self._maybe_relisten(prev, event)

    def _maybe_relisten(self, prev: str, event: dict) -> None:
        """Conversation mode: a finished turn (reply spoken, nothing to say, or
        silence heard) goes straight back to listening, no wake word needed."""
        if not self._in_conversation or self.state != "idle" or self.dnd or self._enrolling:
            return
        if prev not in ("thinking", "speaking", "listening"):
            return
        if event.get("type") in ("tts_done", "llm_done", "final_transcript"):
            self.on_event({"type": "activate", "source": "conversation"})

    def set_barge_in(self, enabled: bool) -> None:
        """Let the listener talk over JARVIS (needs the mic open while it speaks)."""
        self._barge_in = enabled
        self._barge_since = None
        self._sync_mic()

    def tick(self) -> None:
        """Called a few times a second by the runtime: hang up after silence,
        and confirm a spoken interruption."""
        now = self._clock()
        if self.state == "listening" and self._in_conversation and self._conv_timeout is not None:
            if not self._hearing and now - self._listen_since >= self._conv_timeout:
                self.on_event({"type": "sleep"})
        elif self.state == "speaking" and self._barge_since is not None:
            if now - self._barge_since >= self._barge_confirm_s:
                self.on_event({"type": "barge_in"})

    def on_frame(self, kind: str, text: Optional[str] = None) -> None:
        s = self.state
        if self._enrolling:
            # Voice setup: utterances are takes, not chat turns.
            if kind == "TranscriptionFrame" and self.enroller is not None:
                self.enroller.on_transcript(text or "")
            return
        if kind in ERROR_FRAMES:
            # e.g. STT failing to load a library: end the turn and tell the
            # shell, rather than sitting in "listening" forever.
            self.on_event({"type": "error", "code": "pipeline_error", "message": text or kind})
            return
        if kind == "VADUserStartedSpeakingFrame":
            if s == "listening":
                self.on_event({"type": "vad_speech_start"})
            elif s == "speaking" and self._barge_in:
                if self._barge_confirm_s <= 0:
                    self.on_event({"type": "barge_in"})
                else:
                    self._barge_since = self._clock()
        elif kind == "VADUserStoppedSpeakingFrame" and s == "speaking":
            self._barge_since = None
        elif kind == "VADUserStoppedSpeakingFrame" and s == "listening":
            self.on_event({"type": "vad_speech_end"})
        elif kind == "InterimTranscriptionFrame" and s == "listening":
            self.on_event({"type": "partial_transcript", "text": text or ""})
        elif kind == "TranscriptionFrame" and s == "listening":
            self.on_event({"type": "final_transcript", "text": text or ""})
        elif kind == "BotStartedSpeakingFrame" and s == "speaking":
            self._bot_speaking = True
            self.on_event({"type": "tts_start"})
        elif kind == "BotStoppedSpeakingFrame" and s == "speaking":
            self._bot_speaking = False
            # The audio drains between sentences while the LLM is still
            # streaming; only a drain after the reply was flushed is the end.
            if self._flushed:
                self.on_event({"type": "tts_done"})
        elif kind == "LLMFullResponseEndFrame" and s == "speaking":
            # The reply's end marker has come out of the speaker queue (the
            # runtime taps it after the output transport): every chunk was
            # synthesised and queued ahead of it. A reply that produced no
            # audio at all (e.g. markdown only) also ends here.
            self._flushed = True
            if not self._bot_speaking:
                self.on_event({"type": "tts_done"})

    # ----------------------------------------------------- speaking voice

    def configure_tts(self, engine: str, model: str, voice: str, *, applied: Optional[str] = None) -> None:
        """Runtime start-up: the saved choice, and the engine the pipeline was built with."""
        self._tts_saved = (engine if engine in ENGINES else "piper", model, voice)
        self._tts_applied = (applied or self._tts_saved[0], model, voice)

    @property
    def tts_saved(self) -> tuple[str, str, str]:
        return self._tts_saved

    @property
    def tts_applied(self) -> tuple[str, str, str]:
        return self._tts_applied

    def tts_message(self) -> dict:
        engine, model, voice = self._tts_saved
        msg: dict = {"engine": engine, "active": self._tts_applied[0], "model": model, "voice": voice}
        if self._tts_pending():
            msg["pending"] = engine
        if self._tts_fallback is not None:
            msg["fallback"] = {"reason": self._tts_fallback}
        return msg

    def _tts_pending(self) -> bool:
        if self._tts_fallback is not None:
            return False

        def key(t: tuple[str, str, str]) -> tuple:
            return t if t[0] == "pocket" else ("piper",)  # Piper has no model or voice to differ on

        return key(self._tts_saved) != key(self._tts_applied)

    def _apply_tts(self) -> None:
        """Swap the speaking engine, only between replies (the next reply uses it)."""
        if not self._tts_pending():
            return
        try:
            if self.on_tts_apply:
                self.on_tts_apply(*self._tts_saved)
            self._tts_applied = self._tts_saved
        except Exception as e:  # noqa: BLE001 - e.g. Pocket failed to load: stay on Piper
            self._fall_back(str(e) or type(e).__name__, send=False)

    def apply_tts_now(self) -> None:
        """Runtime start-up: use the saved engine at once (the session is idle)."""
        if self._tts_pending():
            self._apply_tts()
            self._send({"profile": {"tts": self.tts_message()}})

    def on_tts_error(self, reason: str) -> None:
        """The Pocket voice failed while speaking: switch the live pipeline to Piper."""
        if self._tts_applied[0] == "pocket":
            self._fall_back(reason)

    def _fall_back(self, reason: str, send: bool = True) -> None:
        self._tts_fallback = reason
        try:
            if self.on_tts_apply:
                self.on_tts_apply("piper", self._tts_saved[1], self._tts_saved[2])
        finally:
            self._tts_applied = ("piper", self._tts_saved[1], self._tts_saved[2])
        if send:
            self._send({"profile": {"tts": self.tts_message()}})

    def _set_tts(self, cmd: dict) -> None:
        engine = cmd.get("engine")
        model = cmd.get("model", self._tts_saved[1])
        voice = cmd.get("voice", self._tts_saved[2])
        if engine not in ENGINES or model not in MODEL_IDS or voice not in POCKET_VOICES:
            self._send({"profile": {"tts": self.tts_message()}})  # ignore a bad request
            return
        self._tts_saved = (engine, model, voice)
        self._tts_fallback = None  # an explicit choice, including "try Pocket again"
        if self.on_tts_change:
            self.on_tts_change({"tts_engine": engine, "pocket_model": model, "pocket_voice": voice})
        if self.state == "idle":
            self._apply_tts()
        self._send({"profile": {"tts": self.tts_message()}})

    def _tts_sample(self, cmd: dict) -> None:
        def reply(status: str, message: Optional[str] = None, voice: Optional[str] = None) -> None:
            body: dict = {"status": status}
            if voice:
                body["voice"] = voice
            if message:
                body["message"] = message
            self._send({"tts_sample": body})

        if cmd.get("action") == "stop":
            self._stop_sample()
            return
        model, voice = cmd.get("model"), cmd.get("voice")
        if cmd.get("action") != "play" or model not in MODEL_IDS or voice not in POCKET_VOICES:
            reply("error", "That sample isn't available.")
        elif self.state != "idle" or self._enrolling:
            reply("error", "JARVIS is busy right now.", voice)
        elif self.sample_player is None:
            reply("error", "Voice samples need the local voice stack.", voice)
        else:
            self.sample_player.play(model, voice, lambda status, message=None: reply(status, message, voice))

    def _stop_sample(self) -> None:
        if self.sample_player is not None:
            self.sample_player.stop()

    @property
    def enrolling(self) -> bool:
        return self._enrolling

    def on_wake(self) -> None:
        """The wake-word model fired. Only acts when armed, idle and not in setup."""
        if self.wake_enabled and not self.dnd and self.state == "idle" and not self._enrolling:
            self.on_event({"type": "activate", "source": "wake_word"})

    def finish_enrollment(self) -> None:
        self._enrolling = False
        self._sync_mic()

    def on_command(self, cmd: dict) -> None:
        kind = cmd.get("type")
        if kind == "set_wake_word":
            self.wake_enabled = bool(cmd.get("enabled"))
            if self.on_profile_change:
                self.on_profile_change({"wake_word": self.wake_enabled})
            self._send({"profile": {"wake_word": self.wake_enabled}})
            return
        if kind == "set_dnd":
            self.dnd = bool(cmd.get("enabled"))
            if self.dnd:
                self._in_conversation = False
            return
        if kind == "set_interrupt":
            self.set_barge_in(bool(cmd.get("enabled")))
            if self.on_profile_change:
                self.on_profile_change({"interrupt": self._barge_in})
            self._send({"profile": {"wake_word": self.wake_enabled, "interrupt": self._barge_in}})
            return
        if kind == "set_tts":
            self._set_tts(cmd)
            return
        if kind == "tts_sample":
            self._tts_sample(cmd)
            return
        if kind == "enroll_start":
            if self.enroller is None:
                self._send({"enroll": {"status": "error", "message": "Voice setup needs the local voice stack."}})
            elif self.state != "idle":
                self._send({"enroll": {"status": "error", "message": "Finish or cancel the current voice turn first."}})
            else:
                self._enrolling = True
                self._sync_mic()
                self.enroller.start()
            return
        if kind == "enroll_cancel":
            if self._enrolling and self.enroller is not None:
                self.enroller.cancel()
            self.finish_enrollment()
            return
        if self.state not in ("thinking", "speaking"):
            return  # the turn was cancelled or interrupted: drop late speech
        if kind == "speak":
            text = cmd.get("text") or ""
            if not self._spoke:
                if not text.strip():
                    return  # leading whitespace is not a first token
                self._spoke = True
                self.on_event({"type": "llm_first_token"})
            self._audio.speak(text)
        elif kind == "speak_end":
            if not self._spoke:
                self.on_event({"type": "llm_done"})
                return
            # TTS flushes the rest; the turn ends when the end marker comes
            # out of the speaker queue (LLMFullResponseEndFrame above).
            self._audio.end_speech()

    # ------------------------------------------------------------ helpers

    def _reset_reply(self) -> None:
        self._spoke = False
        self._flushed = False
        self._bot_speaking = False

    def _sync_mic(self) -> None:
        want = self._enrolling or self.state == "listening" or (self._barge_in and self.state == "speaking")
        if want != self._mic_open:
            self._mic_open = want
            self._audio.set_mic(want)
