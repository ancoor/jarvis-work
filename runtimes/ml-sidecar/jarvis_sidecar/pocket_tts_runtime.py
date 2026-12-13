"""Real ports for Pocket TTS (machine-only where it needs the model).

Never imports ``pocket_tts`` or ``torch`` at module level, and never uses
``pipecat-ai[pocket-tts]`` (it pins ``pocket-tts<3`` and loads eagerly). The
model is loaded from files this app downloaded itself, through a rewritten
config that points at those local files, so loading needs no network and no
Hugging Face cache outside ``<voices_dir>/pocket``.

Downloads use plain HTTPS with a Range header (see ``HfDownloader``), not
``hf_hub_download``: huggingface_hub 2.x drops a partial file on failure (no
resume) and its Xet backend ignores a cancel raised from the progress bar.

Layout under ``<voices_dir>/pocket``::

    files/<model id>/        the downloaded files of one model, in repo layout (delete = free it)
    config/<model id>.yaml   the library config rewritten to local paths
"""
from __future__ import annotations

import errno
import re
import shutil
import threading
from pathlib import Path
from typing import Any, Callable, Iterator, Optional

from .pocket import (
    POCKET_MODELS,
    REPO,
    SAMPLE_TEXT,
    Cancelled,
    DiskFullError,
    OfflineError,
    PocketError,
    PocketFile,
    PocketManager,
    file_table,
    model_by_id,
    model_files,
)

RELEASE_AFTER_S = 60.0  # a sample's model is released this long after the last one


def pocket_root() -> Path:
    from .voice_runtime import voices_dir  # lazy: keeps this module light

    root = voices_dir() / "pocket"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _dir_bytes(path: Path) -> int:
    total = 0
    for p in path.rglob("*"):
        try:
            if p.is_file():
                total += p.stat().st_size
        except OSError:
            pass
    return total


# ------------------------------------------------------------------- store


class DirStore:
    """Where the downloaded files live: one folder per model (delete it = free it).

    We keep our own layout instead of the Hugging Face cache: its downloader
    (huggingface_hub 2.x) discards a partial file when a download fails, so it
    cannot resume. A partial here is ``<file>.part``, kept until the next try."""

    def __init__(self, root: Path) -> None:
        self._root = Path(root)

    def cache_dir(self, model_id: str) -> Path:
        return self._root / "files" / model_id

    def file_path(self, f: PocketFile) -> Path:
        return self.cache_dir(f.model) / f.path

    def part_path(self, f: PocketFile) -> Path:
        p = self.file_path(f)
        return p.with_name(p.name + ".part")

    def free_bytes(self) -> int:
        self._root.mkdir(parents=True, exist_ok=True)
        return shutil.disk_usage(self._root).free

    def used_bytes(self) -> int:
        return _dir_bytes(self._root) if self._root.exists() else 0

    def existing_bytes(self, files: list[PocketFile]) -> dict[str, int]:
        out: dict[str, int] = {}
        for f in files:
            done, part = self.file_path(f), self.part_path(f)
            out[f.path] = done.stat().st_size if done.is_file() else (part.stat().st_size if part.is_file() else 0)
        return out

    def _complete(self, model_id: str) -> bool:
        return all(self.file_path(f).is_file() for f in model_files(model_id))

    def downloaded_model(self) -> Optional[str]:
        for m in POCKET_MODELS:
            if self._complete(m.id):
                return m.id
        return None

    def models_on_disk(self) -> list[str]:
        return [m.id for m in POCKET_MODELS if self.cache_dir(m.id).exists()]

    def delete_model(self, model_id: str) -> None:
        shutil.rmtree(self.cache_dir(model_id), ignore_errors=True)
        (self._root / "config" / f"{model_id}.yaml").unlink(missing_ok=True)

    def delete_all(self) -> None:
        shutil.rmtree(self._root, ignore_errors=True)


# -------------------------------------------------------------- downloader


def _is_offline(e: BaseException) -> bool:
    names = {c.__name__ for c in type(e).__mro__}
    if "HTTPError" in names:
        return False  # the server answered: not an offline problem
    if names & {"URLError", "ConnectError", "ConnectionError", "ConnectTimeout", "Timeout", "ReadTimeout", "LocalEntryNotFoundError", "OfflineModeIsEnabled", "NameResolutionError", "gaierror"}:
        return True
    text = str(e)
    return any(s in text for s in ("getaddrinfo", "Name or service", "Max retries exceeded", "Network is unreachable", "timed out"))


def classify_download_error(e: BaseException, free_bytes: Callable[[], int] = lambda: 0) -> BaseException:
    """Turn a library exception into a sentence the owner can read."""
    if isinstance(e, (Cancelled, PocketError)):
        return e
    if isinstance(e, OSError) and getattr(e, "errno", None) == errno.ENOSPC:
        return PocketError("Not enough free space on this drive. Free some space and try again.")
    if _is_offline(e):
        return OfflineError()
    return e


CHUNK = 256 * 1024


class HfDownloader:
    """Downloads the pinned files straight from the open repo over HTTPS with a
    ``Range`` header: real byte progress, cancel that stops at once, and a
    ``.part`` file kept so the same button resumes."""

    def __init__(self, store: DirStore, *, opener: Optional[Callable[..., Any]] = None, paths_info: Optional[Callable[..., Any]] = None) -> None:
        self._store = store
        self._opener = opener
        self._paths_info = paths_info

    def file_sizes(self, files: list[PocketFile]) -> dict[str, int]:
        try:
            info = self._paths_info
            if info is None:
                from huggingface_hub import HfApi

                info = HfApi().get_paths_info
            sizes: dict[str, int] = {}
            for rev in sorted({f.revision for f in files}):
                paths = [f.path for f in files if f.revision == rev]
                for item in info(REPO, paths, revision=rev):
                    sizes[item.path] = int(item.size)
            missing = [f.path for f in files if f.path not in sizes]
            if missing:
                raise PocketError(f"The voice files have moved on the download site ({missing[0]}). Update JARVIS and try again.")
            return sizes
        except Exception as e:  # noqa: BLE001
            raise classify_download_error(e) from e

    def fetch(self, file: PocketFile, size: int, on_progress: Callable[[int], None], cancel: threading.Event) -> None:
        import urllib.error
        import urllib.request

        dest, part = self._store.file_path(file), self._store.part_path(file)
        dest.parent.mkdir(parents=True, exist_ok=True)
        have = part.stat().st_size if part.is_file() else 0
        if have > size:
            part.unlink()
            have = 0
        url = f"https://huggingface.co/{REPO}/resolve/{file.revision}/{file.path}"
        try:
            if have < size:
                headers = {"User-Agent": "jarvis-sidecar"}
                if have:
                    headers["Range"] = f"bytes={have}-"
                opener = self._opener or urllib.request.urlopen
                with opener(urllib.request.Request(url, headers=headers), timeout=30) as resp:
                    if have and getattr(resp, "status", 200) != 206:
                        have = 0  # the server ignored Range: start this file over
                    with part.open("ab" if have else "wb") as out:
                        done = have
                        on_progress(done)
                        while True:
                            if cancel.is_set():
                                raise Cancelled()
                            chunk = resp.read(CHUNK)
                            if not chunk:
                                break
                            out.write(chunk)
                            done += len(chunk)
                            on_progress(done)
            if part.stat().st_size != size:
                raise PocketError("The download came up short. Try again; what arrived is kept.")
            part.replace(dest)
        except Exception as e:  # noqa: BLE001
            raise classify_download_error(e) from e


# ------------------------------------------------------------------ memory


class PsutilMemory:
    def available_mb(self) -> int:
        return int(self._vm()[0] / 1_000_000)

    def total_mb(self) -> int:
        return int(self._vm()[1] / 1_000_000)

    @staticmethod
    def _vm() -> tuple[int, int]:
        try:
            import psutil

            vm = psutil.virtual_memory()
            return int(vm.available), int(vm.total)
        except ImportError:
            pass
        import sys

        if sys.platform == "win32":
            import ctypes

            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong), ("ullTotalPhys", ctypes.c_ulonglong),
                            ("ullAvailPhys", ctypes.c_ulonglong), ("ullTotalPageFile", ctypes.c_ulonglong),
                            ("ullAvailPageFile", ctypes.c_ulonglong), ("ullTotalVirtual", ctypes.c_ulonglong),
                            ("ullAvailVirtual", ctypes.c_ulonglong), ("sullAvailExtendedVirtual", ctypes.c_ulonglong)]

            st = MEMORYSTATUSEX()
            st.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st))  # type: ignore[attr-defined]
            return int(st.ullAvailPhys), int(st.ullTotalPhys)
        try:
            info = {k: int(v.split()[0]) * 1024 for k, v in (l.split(":", 1) for l in open("/proc/meminfo"))}
            return info.get("MemAvailable", 0), info.get("MemTotal", 0)
        except OSError:
            return 0, 0


# ------------------------------------------------------------------ engine


class PocketEngine:  # pragma: no cover - needs the model (machine-only)
    """The loaded Pocket model. Lazy: nothing loads until ``load`` is called."""

    def __init__(self, store: DirStore, root: Path) -> None:
        self._store = store
        self._root = Path(root)
        self._model: Any = None
        self._model_id: Optional[str] = None
        self._states: dict[tuple[str, str], Any] = {}
        self._lock = threading.RLock()

    @property
    def loaded_model(self) -> Optional[str]:
        return self._model_id

    @property
    def sample_rate(self) -> int:
        return int(self._model.sample_rate)

    def _local_config(self, model_id: str) -> Path:
        import pocket_tts

        src = Path(pocket_tts.__file__).parent / "config" / f"{model_id}.yaml"
        text = src.read_text(encoding="utf-8")
        base = self._store.cache_dir(model_id)

        def local(m: "re.Match[str]") -> str:
            return str(base / m.group(1))

        text = re.sub(r"hf://" + re.escape(REPO) + r"/(\S+?)@([0-9a-f]{40})", local, text)
        # Load the open-repo bundle directly; never try the gated repo.
        nocloning = re.search(r"^weights_path_without_voice_cloning: (.*)$", text, re.M)
        if nocloning is None:
            raise PocketError("This Pocket version has no open-repo weights. Update JARVIS and try again.")
        text = re.sub(r"^weights_path: .*$", lambda _m: "weights_path: " + nocloning.group(1), text, flags=re.M)
        text = re.sub(r"^weights_path_without_voice_cloning:.*\n", "", text, flags=re.M)
        out = self._root / "config" / f"{model_id}.yaml"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(text, encoding="utf-8")
        return out

    def load(self, model_id: str) -> None:
        with self._lock:
            if self._model_id == model_id and self._model is not None:
                return
            self.unload()
            from pocket_tts import TTSModel

            self._model = TTSModel.load_model(config=self._local_config(model_id))
            self._model_id = model_id

    def unload(self) -> None:
        with self._lock:
            self._model = None
            self._model_id = None
            self._states.clear()

    def voice_state(self, voice: str) -> Any:
        with self._lock:
            key = (self._model_id or "", voice)
            if key not in self._states:
                # A named voice is a precomputed safetensors file (no cloning, no audio prompt).
                self._states[key] = self._model.get_state_for_audio_prompt(self._store.file_path(_voice_file(self._model_id, voice)))
            return self._states[key]

    def stream(self, voice: str, text: str, stop: Optional[threading.Event] = None) -> Iterator[bytes]:
        """int16 PCM chunks at ``sample_rate``. ``stop`` ends generation early."""
        state = self.voice_state(voice)
        for chunk in self._model.generate_audio_stream(state, text, copy_state=True, stop=stop):
            yield (chunk.clamp(-1.0, 1.0) * 32767).to(__import__("torch").int16).numpy().tobytes()


def _voice_file(model_id: Optional[str], voice: str) -> PocketFile:
    from .pocket import voice_file

    return voice_file(model_id or "", voice)


class PocketHost:  # pragma: no cover - machine-only wiring
    """Owns the one engine, and releases it a minute after the last sample
    unless Pocket is the engine the pipeline speaks with."""

    def __init__(self, engine: PocketEngine, is_active: Callable[[], bool]) -> None:
        self.engine = engine
        self.is_active = is_active
        self._timer: Optional[threading.Timer] = None

    def acquire(self, model_id: str) -> PocketEngine:
        if self._timer:
            self._timer.cancel()
        self.engine.load(model_id)
        return self.engine

    def release_later(self) -> None:
        if self._timer:
            self._timer.cancel()
        if self.is_active():
            return
        self._timer = threading.Timer(RELEASE_AFTER_S, lambda: None if self.is_active() else self.engine.unload())
        self._timer.daemon = True
        self._timer.start()


class PocketVerifier:  # pragma: no cover - needs the model
    """Loads the model once and makes about one second of audio."""

    def __init__(self, host: PocketHost) -> None:
        self._host = host

    def verify(self, model_id: str, voice: str) -> None:
        engine = self._host.acquire(model_id)
        try:
            samples = 0
            for pcm in engine.stream(voice, "Checking the voice."):
                samples += len(pcm) // 2
                if samples >= engine.sample_rate:
                    break
            if samples < engine.sample_rate // 10:
                raise PocketError("The voice made no sound.")
        finally:
            self._host.release_later()


class SamplePlayer:  # pragma: no cover - needs the model and a speaker
    """Plays the fixed sample sentence through the speaker (the sidecar owns the device)."""

    def __init__(self, host: PocketHost, *, open_output: Optional[Callable[[int], Any]] = None) -> None:
        self._host = host
        self._open_output = open_output or _pyaudio_output
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def play(self, model: str, voice: str, on_status: Callable[..., None]) -> None:
        self.stop()
        stop = self._stop = threading.Event()

        def run() -> None:
            try:
                on_status("preparing")
                engine = self._host.acquire(model)
                engine.voice_state(voice)
                if stop.is_set():
                    return
                on_status("playing")
                out = self._open_output(engine.sample_rate)
                try:
                    for pcm in engine.stream(voice, SAMPLE_TEXT, stop):
                        if stop.is_set():
                            break
                        out.write(pcm)
                finally:
                    out.close()
            except Exception as e:  # noqa: BLE001
                on_status("error", f"The sample didn't play ({str(e)[:100]}).")
                return
            finally:
                self._host.release_later()
            on_status("done")

        self._thread = threading.Thread(target=run, daemon=True, name="pocket-sample")
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()


def _pyaudio_output(rate: int) -> Any:  # pragma: no cover - needs a speaker
    import pyaudio

    pa = pyaudio.PyAudio()
    stream = pa.open(format=pyaudio.paInt16, channels=1, rate=rate, output=True)

    class Out:
        def write(self, pcm: bytes) -> None:
            stream.write(pcm)

        def close(self) -> None:
            stream.stop_stream()
            stream.close()
            pa.terminate()

    return Out()


# --------------------------------------------------------- pipecat service


def make_pocket_service(host: PocketHost, get_choice: Callable[[], tuple[str, str]], on_failure: Callable[[str], None]):  # pragma: no cover
    """A Pipecat TTS service backed by the lazy host. Pipecat is imported here,
    not at module level. The model loads on the first sentence, never at session start."""
    import asyncio

    from pipecat.frames.frames import ErrorFrame
    from pipecat.services.settings import TTSSettings
    from pipecat.services.tts_service import TTSService
    from pipecat.transcriptions.language import Language

    class JarvisPocketTTS(TTSService):
        Settings = TTSSettings
        _settings: TTSSettings

        def __init__(self, **kwargs: Any) -> None:
            default = self.Settings(model=None, voice=get_choice()[1], language=Language.EN)
            super().__init__(push_start_frame=True, push_stop_frames=True, settings=default, **kwargs)

        def can_generate_metrics(self) -> bool:
            return True

        def language_to_service_language(self, language: Language) -> str:
            return "english"

        async def run_tts(self, text: str, context_id: str):
            model, voice = get_choice()
            stop = threading.Event()

            def sync_next(it: Iterator[bytes]) -> Optional[bytes]:
                try:
                    return next(it)
                except StopIteration:
                    return None

            async def audio() -> Any:
                engine = await asyncio.to_thread(host.acquire, model)
                stream = engine.stream(voice, text, stop)
                while True:
                    chunk = await asyncio.to_thread(sync_next, stream)
                    if chunk is None:
                        return
                    yield chunk

            try:
                await self.start_tts_usage_metrics(text)
                engine_rate = 24000  # Pocket's model rate; the real one is read once loaded
                async for frame in self._stream_audio_frames_from_iterator(audio(), in_sample_rate=engine_rate, context_id=context_id):
                    await self.stop_ttfb_metrics()
                    yield frame
            except Exception as e:  # noqa: BLE001
                on_failure(str(e) or type(e).__name__)
                yield ErrorFrame(error=f"Pocket voice failed: {e}")
            finally:
                stop.set()
                await self.stop_ttfb_metrics()

    return JarvisPocketTTS()


class TtsSwitch:  # pragma: no cover - needs Pipecat
    """Piper and Pocket behind one Pipecat ``ServiceSwitcher`` (manual strategy).
    The Pocket service is lazy, so having it in the pipeline costs nothing
    until the first sentence is spoken with it."""

    def __init__(self, piper: Any, pocket: Any) -> None:
        from pipecat.pipeline.service_switcher import ServiceSwitcher, ServiceSwitcherStrategyManual

        self.piper = piper
        self.pocket = pocket
        self.processor = ServiceSwitcher([piper, pocket], strategy_type=ServiceSwitcherStrategyManual)

    def frame_for(self, engine: str) -> Any:
        from pipecat.frames.frames import ManuallySwitchServiceFrame

        return ManuallySwitchServiceFrame(service=self.pocket if engine == "pocket" else self.piper)


_HOST: Optional[PocketHost] = None


def shared_host() -> PocketHost:  # pragma: no cover - machine-only wiring
    """One engine per process, shared by the pipeline, the samples and the verifier."""
    global _HOST
    if _HOST is None:
        root = pocket_root()
        _HOST = PocketHost(PocketEngine(DirStore(root), root), lambda: False)
    return _HOST


def build_manager(
    *,
    get_choice: Callable[[], tuple[str, str, str]],
    on_downloaded: Callable[[str, str], None],
    on_removed: Callable[[], None],
    host: Optional[PocketHost] = None,
) -> PocketManager:  # pragma: no cover - wiring
    import time

    from .pocket_install import UvInstaller

    root = pocket_root()
    store = DirStore(root)
    host = host or shared_host()
    return PocketManager(
        installer=UvInstaller(), downloader=HfDownloader(store), store=store, memory=PsutilMemory(),
        verifier=PocketVerifier(host), clock=time.monotonic, get_choice=get_choice,
        on_downloaded=on_downloaded, on_removed=on_removed,
    )


__all__ = ["DirStore", "HfDownloader", "PsutilMemory", "PocketEngine", "PocketHost", "PocketVerifier", "SamplePlayer", "TtsSwitch", "shared_host", "build_manager", "make_pocket_service", "pocket_root", "model_by_id", "file_table", "DiskFullError"]
