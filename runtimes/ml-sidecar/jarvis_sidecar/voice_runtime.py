"""Pipecat runtime for local voice (ADR-0006; machine-only).

Microphone -> gate -> Silero VAD -> faster-whisper -> [input tap] -> Piper TTS
-> speaker -> [output tap]. The taps report frame kinds to
``VoiceSessionCore``, which owns the turn; the core drives this module back
through ``PipecatAudio`` (mic gate, speak, end speech, interrupt). All turn
logic is in the core and unit-tested. This file only adapts Pipecat 1.16 and is
exercised on the box.

Sentence chunking (spec Module 04 "sentence chunker") is Pipecat's TTS text
aggregation: reply chunks arrive as LLMTextFrames between
LLMFullResponseStart/End frames, the TTS service synthesises sentence by
sentence and flushes the remainder on LLMFullResponseEndFrame.

Heavy imports happen inside ``start_voice_runtime`` so the sidecar still
imports when the voice extra is not installed.
"""
from __future__ import annotations

import asyncio
import os
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional

from .voice import VoiceConfig
from .enrollment import EnrollmentFlow, EnrollmentSession, personal_threshold
from .pocket import PocketError
from .voice_device import probe_stt_device
from .voice_session import ERROR_FRAMES, INPUT_FRAMES, OUTPUT_FRAMES, VoiceSessionCore
from .wake import VoiceProfile, WakeDetector
from .pocket_tts_runtime import DirStore, SamplePlayer, TtsSwitch, make_pocket_service, pocket_root, shared_host
from .wake_runtime import WakeScorer, ensure_wake_models, train_verifier

try:  # Pipecat logs through loguru; use the same sink so our lines show up.
    from loguru import logger as log
except ImportError:  # pragma: no cover - voice extra not installed
    import logging

    log = logging.getLogger("jarvis.voice")


def voices_dir() -> Path:
    base = os.environ.get("JARVIS_VOICE_MODELS_DIR") or os.path.join(
        os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "jarvis", "voices"
    )
    path = Path(base)
    path.mkdir(parents=True, exist_ok=True)
    return path


def _log_task_failure(task: "asyncio.Task[Any]") -> None:
    if not task.cancelled() and task.exception() is not None:
        log.error(f"voice runtime task failed: {task.exception()!r}")


class VoiceRuntime:
    """A running pipeline plus its session core. Stop it when the shell disconnects."""

    def __init__(self, core: VoiceSessionCore, task: Any, background: list["asyncio.Task[Any]"]) -> None:
        self.core = core
        self._task = task
        self._background = background

    async def stop(self) -> None:  # pragma: no cover - machine only
        await self._task.cancel()
        # Wait for the runner, but never swallow our own caller's cancellation.
        await asyncio.wait(self._background, timeout=10)
        for t in self._background:
            t.cancel()


def build_models(config: VoiceConfig):  # pragma: no cover - machine only
    """Silero VAD, faster-whisper and Piper. Whisper and Piper download (first
    run) and load their models synchronously in their constructors, so callers
    run this off the event loop. setup.ps1 -Voice calls it once to prefetch, so
    voice works offline afterwards."""
    from pipecat.audio.vad.silero import SileroVADAnalyzer
    from pipecat.audio.vad.vad_analyzer import VADParams
    from pipecat.processors.audio.vad_processor import VADProcessor
    from pipecat.services.piper.tts import PiperTTSService
    from pipecat.services.whisper.stt import WhisperSTTService

    vad = VADProcessor(
        vad_analyzer=SileroVADAnalyzer(
            sample_rate=config.sample_rate,
            params=VADParams(stop_secs=config.vad_min_silence_ms / 1000),
        )
    )
    device, compute_type = probe_stt_device()
    log.info(f"Whisper on {device} ({compute_type})")
    stt = WhisperSTTService(
        device=device,
        compute_type=compute_type,
        # hotwords nudges decoding towards the assistant's name ("Jarvis", not "Darbes").
        settings=WhisperSTTService.Settings(model=config.stt_model, hotwords="Jarvis", **({"language": config.language} if config.language else {})),
    )
    tts = PiperTTSService(download_dir=voices_dir(), settings=PiperTTSService.Settings(voice=config.tts_voice))
    return vad, stt, tts


async def start_voice_runtime(  # pragma: no cover - machine only
    config: VoiceConfig,
    send: Callable[[dict], None],
    *,
    trace: Optional[Callable[[str], None]] = None,
) -> VoiceRuntime:
    from pipecat.frames.frames import (
        InputAudioRawFrame,
        LLMFullResponseEndFrame,
        LLMFullResponseStartFrame,
        LLMTextFrame,
    )
    from pipecat.pipeline.pipeline import Pipeline
    from pipecat.pipeline.runner import PipelineRunner
    from pipecat.pipeline.task import PipelineTask
    from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
    from pipecat.transports.local.audio import LocalAudioTransport, LocalAudioTransportParams

    loop = asyncio.get_running_loop()

    class MicGate(FrameProcessor):
        """Drops mic audio unless the session wants to hear the user. Reply
        frames are injected here, right after the gate, so they reach TTS in
        order and an interruption broadcast from here flushes them."""

        def __init__(self) -> None:
            super().__init__()
            self.open = False

        async def process_frame(self, frame, direction):
            await super().process_frame(frame, direction)
            if isinstance(frame, InputAudioRawFrame) and not self.open:
                return
            await self.push_frame(frame, direction)

    class Tap(FrameProcessor):
        """Reports the frames that matter for the turn, passes everything through."""

        def __init__(self, kinds: frozenset[str], on_frame: Callable[[str, Optional[str]], None]) -> None:
            super().__init__()
            self._kinds = kinds
            self._on_frame = on_frame

        async def process_frame(self, frame, direction):
            await super().process_frame(frame, direction)
            kind = type(frame).__name__
            if kind in self._kinds and direction == FrameDirection.DOWNSTREAM:
                self._on_frame(kind, getattr(frame, "text", None))
            await self.push_frame(frame, direction)

    gate = MicGate()
    outbox: asyncio.Queue = asyncio.Queue()
    pending: set = set()  # keeps background tasks alive until they finish

    async def pump() -> None:
        # One sequential feeder: reply frames reach TTS in the order spoken.
        while True:
            frame = await outbox.get()
            await gate.push_frame(frame)

    class PipecatAudio:
        def __init__(self) -> None:
            self._open_reply = False

        def set_mic(self, open_: bool) -> None:
            gate.open = open_

        def speak(self, text: str) -> None:
            if not self._open_reply:
                self._open_reply = True
                outbox.put_nowait(LLMFullResponseStartFrame())
            outbox.put_nowait(LLMTextFrame(text))

        def end_speech(self) -> None:
            if self._open_reply:
                self._open_reply = False
                outbox.put_nowait(LLMFullResponseEndFrame())

        def interrupt(self) -> None:
            self._open_reply = False
            while not outbox.empty():  # drop reply text not yet handed to TTS
                outbox.get_nowait()
            t = loop.create_task(gate.broadcast_interruption())
            t.add_done_callback(_log_task_failure)

    core = VoiceSessionCore(
        PipecatAudio(), send, barge_in=config.barge_in, barge_confirm_s=0.7,
        conversation_timeout_s=config.conversation_timeout_s, trace=trace,
    )

    # ---- wake word + voice setup (P3-04, ADR-0007) ----
    models_dir = voices_dir() / "wakeword"
    profile = VoiceProfile.load(models_dir)
    wake_ok = await asyncio.to_thread(ensure_wake_models, models_dir)
    wake: dict = {"scorer": None, "takes": None, "detector": WakeDetector(profile.threshold or 0.5)}

    def load_scorers(verifier_name: Optional[str]) -> None:
        verifier = models_dir / verifier_name if verifier_name else None
        wake["scorer"] = WakeScorer(models_dir, verifier=verifier if verifier and verifier.exists() else None)
        if wake["takes"] is None:
            wake["takes"] = WakeScorer(models_dir)  # base model only: judges setup takes

    if wake_ok:
        try:
            await asyncio.to_thread(load_scorers, profile.verifier)
        except Exception as e:  # models unreadable: voice still works, without the wake word
            log.warning(f"wake word unavailable: {e!r}")
            wake_ok = False

    core.wake_enabled = profile.wake_word and wake_ok

    core.set_barge_in(profile.interrupt)

    def on_profile_change(change: dict) -> None:
        if "wake_word" in change:
            profile.wake_word = bool(change["wake_word"])
            core.wake_enabled = profile.wake_word and wake_ok
        if "interrupt" in change:
            profile.interrupt = bool(change["interrupt"])
        profile.save(models_dir)

    core.on_profile_change = on_profile_change

    # Speaking voice: the pipeline always starts on Piper; a saved Pocket choice
    # is applied once the pipeline runs (see ``apply_tts`` below).
    core.configure_tts(profile.tts_engine, profile.pocket_model, profile.pocket_voice, applied="piper")

    def on_tts_change(change: dict) -> None:
        for key, value in change.items():
            setattr(profile, key, value)
        profile.save(models_dir)

    core.on_tts_change = on_tts_change

    def profile_message() -> dict:
        return {"profile": {"wake_word": core.wake_enabled, "interrupt": profile.interrupt, "enrolled": bool(profile.verifier), "available": wake_ok, "tts": core.tts_message()}}

    class Enroller:
        """A fresh setup flow per start; the recorder and core talk to this."""

        def __init__(self) -> None:
            self.session: Optional[EnrollmentSession] = None

        @property
        def active(self) -> bool:
            return self.session is not None and self.session.active

        def start(self) -> None:
            self.session = EnrollmentSession(
                EnrollmentFlow(), send=send, score=wake["takes"].score_clip, train=train, on_finish=lambda _info: None,
            )
            self.session.start()

        def cancel(self) -> None:
            if self.session:
                self.session.cancel()

        def on_clip(self, pcm: bytes) -> None:
            if self.session:
                self.session.on_clip(pcm)

        def on_transcript(self, text: str) -> None:
            if self.session:
                self.session.on_transcript(text)

        def flush(self) -> None:
            if self.session:
                self.session.flush()

    enroller = Enroller()

    def train(positives: list, negatives: list, scores: list) -> None:
        async def run() -> None:
            try:
                with tempfile.TemporaryDirectory() as tmp:
                    path = await asyncio.to_thread(train_verifier, positives, negatives, models_dir, Path(tmp))
                threshold = personal_threshold(scores)
                profile.verifier = path.name
                profile.threshold = threshold
                profile.wake_word = True
                profile.enrolled_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
                profile.save(models_dir)
                await asyncio.to_thread(load_scorers, profile.verifier)
                wake["detector"] = WakeDetector(threshold)
                core.wake_enabled = True
                enroller.session.trained(verifier=path.name, threshold=threshold)
                send(profile_message())
            except Exception as e:
                log.error(f"voice setup training failed: {e!r}")
                enroller.session.failed(str(e))
            finally:
                core.finish_enrollment()

        task = loop.create_task(run())
        pending.add(task)
        task.add_done_callback(pending.discard)

    if wake_ok:
        core.enroller = enroller
    send(profile_message())

    class WakeListener(FrameProcessor):
        """Scores mic audio for "Hey Jarvis" while idle (before the gate, which
        drops audio when nobody is listening). Audio stays in memory."""

        def __init__(self) -> None:
            super().__init__()
            self._armed = False

        async def process_frame(self, frame, direction):
            await super().process_frame(frame, direction)
            if isinstance(frame, InputAudioRawFrame):
                scorer = wake["scorer"]
                if scorer is not None and core.wake_enabled and core.state == "idle" and not core.enrolling:
                    if not self._armed:
                        scorer.reset()
                        self._armed = True
                    score = scorer.feed(frame.audio)
                    if score and wake["detector"].feed(score, time.monotonic()):
                        core.on_wake()
                else:
                    self._armed = False
            await self.push_frame(frame, direction)

    class SetupRecorder(FrameProcessor):
        """During voice setup, captures each utterance (VAD start to stop, plus a
        little lead-in, since VAD confirms speech ~0.2 s late) for the setup flow."""

        PREROLL = int(0.6 * 16000 * 2)

        def __init__(self) -> None:
            super().__init__()
            self._pre = bytearray()
            self._clip: Optional[bytearray] = None

        async def process_frame(self, frame, direction):
            await super().process_frame(frame, direction)
            if enroller.active and direction == FrameDirection.DOWNSTREAM:
                if isinstance(frame, InputAudioRawFrame):
                    if self._clip is not None:
                        self._clip += frame.audio
                    else:
                        self._pre += frame.audio
                        del self._pre[: -self.PREROLL]
                else:
                    kind = type(frame).__name__
                    if kind == "VADUserStartedSpeakingFrame":
                        self._clip = bytearray(self._pre)
                    elif kind == "VADUserStoppedSpeakingFrame" and self._clip is not None:
                        clip, self._clip = bytes(self._clip), None
                        self._pre.clear()
                        enroller.on_clip(clip)
                        loop.call_later(3.0, enroller.flush)  # Whisper heard nothing: judge it anyway
            elif not enroller.active:
                self._clip = None
                self._pre.clear()
            await self.push_frame(frame, direction)

    transport = LocalAudioTransport(
        LocalAudioTransportParams(
            audio_in_enabled=True,
            audio_out_enabled=True,
            audio_in_sample_rate=config.sample_rate,
        )
    )
    vad, stt, tts = await asyncio.to_thread(build_models, config)

    # Piper and Pocket behind one switcher. Pocket is lazy: it loads on its
    # first sentence, so owners who never use it pay nothing.
    host = shared_host()
    host.is_active = lambda: core.tts_applied[0] == "pocket"
    pocket = make_pocket_service(host, lambda: core.tts_applied[1:], core.on_tts_error)
    tts_switch = TtsSwitch(tts, pocket)
    core.sample_player = SamplePlayer(host)

    pipeline = Pipeline([
        transport.input(), WakeListener(), gate, vad, SetupRecorder(), stt, Tap(INPUT_FRAMES, core.on_frame),
        tts_switch.processor, transport.output(), Tap(OUTPUT_FRAMES, core.on_frame),
    ])
    # No idle timeout: a voice session is quiet most of the time.
    task = PipelineTask(pipeline, idle_timeout_secs=None, enable_rtvi=False)

    # Errors travel upstream from any processor (e.g. STT failing to load a
    # GPU library); the task sees them all. Without this the turn would hang.
    @task.event_handler("on_pipeline_error")
    async def _on_error(_task, frame):
        core.on_frame(type(frame).__name__ if type(frame).__name__ in ERROR_FRAMES else "ErrorFrame", str(getattr(frame, "error", "") or frame))
    def apply_tts(engine: str, model: str, voice: str) -> None:
        if engine == "pocket" and DirStore(pocket_root()).downloaded_model() != model:
            raise PocketError("The Pocket voice isn't downloaded yet.")
        t = loop.create_task(task.queue_frame(tts_switch.frame_for(engine)))
        pending.add(t)
        t.add_done_callback(pending.discard)
        t.add_done_callback(_log_task_failure)

    core.on_tts_apply = apply_tts
    runner = PipelineRunner(handle_sigint=False)
    await runner.add_workers(task)
    async def clock_ticks() -> None:
        # Drives conversation timeouts and spoken-interruption confirmation.
        while True:
            await asyncio.sleep(0.25)
            try:
                core.tick()
            except Exception as e:  # never let a timer bug end the session
                log.warning(f"voice tick failed: {e!r}")

    background = [loop.create_task(runner.run()), loop.create_task(pump()), loop.create_task(clock_ticks())]
    for t in background:
        t.add_done_callback(_log_task_failure)
    if core.tts_saved[0] == "pocket":
        core.apply_tts_now()  # the saved choice was Pocket: use it from the first reply
    return VoiceRuntime(core, task, background)


def prefetch(config: Optional[VoiceConfig] = None) -> None:  # pragma: no cover - machine only
    """Download the Whisper, Piper and wake-word models now (setup.ps1 -Voice)."""
    build_models(config or VoiceConfig())
    ensure_wake_models(voices_dir() / "wakeword")


if __name__ == "__main__":  # pragma: no cover
    prefetch()
    print("voice models ready")
