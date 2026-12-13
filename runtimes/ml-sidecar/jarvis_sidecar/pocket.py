"""Pocket TTS setup: catalog and the pure setup state machine.

Pocket (Kyutai, CPU only) is an optional second speaking voice; Piper stays the
default. Everything here is pure and testable: no ``pocket_tts``, ``torch`` or
network import. The slow or machine-only parts (installing the add-on,
downloading and loading the model, playing a sample) are *ports* injected into
``PocketManager``; real ones live in ``pocket_install`` and ``pocket_tts_runtime``.

States (``PocketManager.status()["state"]``)::

    not_installed -> installing -> installed_no_model -> downloading -> ready -> active
    (a failed or cancelled task returns to the state it started from)

The open Hugging Face repo ``kyutai/pocket-tts-without-voice-cloning`` is used
directly (no token, no terms); the gated repo is never touched. No voice
cloning is offered, and every voice is passed explicitly (the library's own
default voice is not on the allow-list).
"""
from __future__ import annotations

import threading
from collections import deque
from dataclasses import dataclass
from typing import Callable, Optional, Protocol

REPO = "kyutai/pocket-tts-without-voice-cloning"
# Revisions the pocket-tts library itself pins for this repo (see its configs);
# we fetch exactly these so the files match what the loader expects.
REV_WEIGHTS = "a7056f505a4a8ca72d8b5fb1440071d6f1a35739"
REV_TOKENIZER_ENGLISH = "00eac05ed3d16bdc3f6b5d598874019c34a89214"
REV_TOKENIZER_DISTILLED = "08ffc58775e62aad9409511b9591c9af626270f3"

CREDIT = (
    "Pocket voice by Kyutai, licensed CC BY 4.0. Voices: VCTK corpus "
    "(University of Edinburgh, CC BY 4.0) and public-domain (CC0) recordings."
)
SAMPLE_TEXT = "Hello, I'm Jarvis. This is how I will sound when I read your replies."
HEADROOM_MB = 2048  # Whisper and the language model need room too
DEFAULT_MODEL = "english"
DEFAULT_VOICE = "eve"
ENGINES = ("piper", "pocket")


@dataclass(frozen=True)
class PocketModel:
    id: str
    label: str
    disk_mb: int
    ram_mb: int  # memory while speaking
    speed: str
    tokenizer: str  # file name in the repo folder
    tokenizer_rev: str


POCKET_MODELS: tuple[PocketModel, ...] = (
    PocketModel("english", "Standard (most natural)", 219, 1100, "Starts speaking in about 0.1 s; 4x faster than real time", "tokenizer.json", REV_TOKENIZER_ENGLISH),
    PocketModel("english_7m_2026-10", "Medium", 66, 600, "Faster, a little less natural", "tokenizer.model", REV_TOKENIZER_DISTILLED),
    PocketModel("english_2m_2026-10", "Small (fastest)", 47, 500, "Fastest, simplest sound", "tokenizer.model", REV_TOKENIZER_DISTILLED),
)
MODEL_IDS = tuple(m.id for m in POCKET_MODELS)

# Voices offered: only those whose licence allows commercial use with credit.
# Excluded on purpose and never listed: cosette, jean (CC BY-NC), giovanni,
# lola, juergen, rafael (licence not stated), alba (licence unverified; it is
# also the library's default voice, so always pass voice= explicitly).
POCKET_VOICES: dict[str, str] = {
    "anna": "CC BY 4.0",
    "azelma": "CC BY 4.0",
    "charles": "CC BY 4.0",
    "eponine": "CC BY 4.0",
    "eve": "CC BY 4.0",
    "fantine": "CC BY 4.0",
    "george": "CC BY 4.0",
    "jane": "CC BY 4.0",
    "mary": "CC BY 4.0",
    "michael": "CC BY 4.0",
    "javert": "CC0",
    "marius": "CC0",
}


@dataclass(frozen=True)
class PocketFile:
    model: str  # which model this file belongs to (also its cache folder)
    path: str  # path inside the repo
    revision: str


def model_by_id(model_id: str) -> PocketModel:
    for m in POCKET_MODELS:
        if m.id == model_id:
            return m
    raise ValueError(f"unknown Pocket model: {model_id!r}")


def model_files(model_id: str) -> list[PocketFile]:
    """The model-level files (no voice): weights and tokenizer."""
    m = model_by_id(model_id)
    base = f"languages/{m.id}"
    return [
        PocketFile(m.id, f"{base}/model.safetensors", REV_WEIGHTS),
        PocketFile(m.id, f"{base}/{m.tokenizer}", m.tokenizer_rev),
    ]


def voice_file(model_id: str, voice: str) -> PocketFile:
    if voice not in POCKET_VOICES:
        raise ValueError(f"voice not offered: {voice!r}")
    model_by_id(model_id)
    return PocketFile(model_id, f"languages/{model_id}/embeddings/{voice}.safetensors", REV_WEIGHTS)


def file_table(model_id: str, voice: str) -> list[PocketFile]:
    """Everything a download fetches for one model and voice. A table in code
    (and tested) so a repo change breaks a test, not the owner."""
    return [*model_files(model_id), voice_file(model_id, voice)]


def fits_memory(model: PocketModel, available_mb: int) -> bool:
    return available_mb >= model.ram_mb + HEADROOM_MB


def recommend(available_mb: int) -> str:
    """The largest model whose memory plus headroom fits in available RAM;
    Small when none does."""
    for m in POCKET_MODELS:  # largest first
        if fits_memory(m, available_mb):
            return m.id
    return POCKET_MODELS[-1].id


# ------------------------------------------------------------------ errors


class PocketError(Exception):
    """A failure with a sentence the owner can read."""

    kind = "other"


class Cancelled(Exception):
    """Raised inside a task when the owner cancelled it."""


class OfflineError(PocketError):
    kind = "offline"

    def __init__(self) -> None:
        super().__init__("Can't reach the download site. Check your internet and try again. What's already downloaded is kept.")


class DiskFullError(PocketError):
    kind = "disk"

    def __init__(self, needed_bytes: int, free_bytes: int) -> None:
        super().__init__(f"Not enough free space. This needs {_mb(needed_bytes)} MB and you have {_mb(free_bytes)} MB free.")
        self.needed_bytes = needed_bytes
        self.free_bytes = free_bytes


class IllegalMove(Exception):
    """The requested action is not allowed in the current state."""


def _mb(n: int) -> int:
    return int(round(n / 1_000_000))


# ------------------------------------------------------------------- ports


class Installer(Protocol):
    def blocker(self) -> Optional[str]: ...
    def is_installed(self) -> bool: ...
    def installed_bytes(self) -> int: ...
    def install(self, on_progress: Callable[[str, Optional[float]], None], cancel: threading.Event) -> None: ...
    def uninstall(self) -> None: ...


class Downloader(Protocol):
    def file_sizes(self, files: list[PocketFile]) -> dict[str, int]: ...
    def fetch(self, file: PocketFile, size: int, on_progress: Callable[[int], None], cancel: threading.Event) -> None: ...


class Store(Protocol):
    def free_bytes(self) -> int: ...
    def used_bytes(self) -> int: ...
    def existing_bytes(self, files: list[PocketFile]) -> dict[str, int]: ...
    def downloaded_model(self) -> Optional[str]: ...
    def models_on_disk(self) -> list[str]: ...
    def delete_model(self, model_id: str) -> None: ...
    def delete_all(self) -> None: ...


class MemoryProbe(Protocol):
    def available_mb(self) -> int: ...
    def total_mb(self) -> int: ...


class Verifier(Protocol):
    def verify(self, model_id: str, voice: str) -> None: ...


Clock = Callable[[], float]


class ThreadRunner:
    """Runs a task off the caller's thread (the HTTP request returns at once)."""

    def run(self, fn: Callable[[], None]) -> None:
        threading.Thread(target=fn, daemon=True, name="pocket-task").start()


class InlineRunner:
    """Runs the task before returning: for tests."""

    def run(self, fn: Callable[[], None]) -> None:
        fn()


def eta_round(seconds: float) -> int:
    """Round a time-left figure for display: 5 s steps under a minute, whole minutes after."""
    if seconds < 60:
        return max(5, int(round(seconds / 5.0)) * 5)
    return int(round(seconds / 60.0)) * 60


ETA_MIN_ELAPSED_S = 5.0
ETA_MIN_PERCENT = 3.0
ETA_WINDOW_S = 5.0


class _Task:
    def __init__(self, kind: str, started: float) -> None:
        self.kind = kind
        self.phase = "resolving"
        self.status = "running"  # running | done | error | cancelled
        self.done = 0
        self.total = 0
        self.estimated = False
        self.percent_hint: Optional[float] = None  # for estimated tasks
        self.error: Optional[str] = None
        self.error_kind: Optional[str] = None
        self.cancellable = True
        self.freed_bytes: Optional[int] = None
        self.started = started
        self.ended: Optional[float] = None
        self.samples: deque[tuple[float, int]] = deque()
        self.cancel = threading.Event()


class PocketManager:
    def __init__(
        self,
        *,
        installer: Installer,
        downloader: Downloader,
        store: Store,
        memory: MemoryProbe,
        verifier: Verifier,
        clock: Clock,
        runner=None,
        get_choice: Callable[[], tuple[str, str, str]] = lambda: ("piper", DEFAULT_MODEL, DEFAULT_VOICE),
        on_downloaded: Callable[[str, str], None] = lambda model, voice: None,
        on_removed: Callable[[], None] = lambda: None,
    ) -> None:
        self._installer = installer
        self._downloader = downloader
        self._store = store
        self._memory = memory
        self._verifier = verifier
        self._clock = clock
        self._runner = runner or ThreadRunner()
        self._get_choice = get_choice
        self._on_downloaded = on_downloaded
        self._on_removed = on_removed
        self._lock = threading.RLock()
        self._task: Optional[_Task] = None

    # -------------------------------------------------------------- state

    def _busy(self) -> bool:
        return self._task is not None and self._task.status == "running"

    def _state(self) -> str:
        t = self._task
        if t is not None and t.status == "running":
            return "installing" if t.kind == "install" else "downloading"
        if not self._installer.is_installed():
            return "not_installed"
        if self._store.downloaded_model() is None:
            return "installed_no_model"
        return "active" if self._get_choice()[0] == "pocket" else "ready"

    def status(self) -> dict:
        with self._lock:
            engine, model, voice = self._get_choice()
            available = self._memory.available_mb()
            blocker = None if self._installer.is_installed() else self._installer.blocker()
            recommended = recommend(available)
            files = file_table(model, voice)
            existing = self._store.existing_bytes(files)
            partial = sum(existing.values()) if self._store.downloaded_model() != model else 0
            return {
                "state": self._state(),
                "installed": self._installer.is_installed(),
                "canInstall": blocker is None,
                "installBlocker": blocker,
                "engine": engine,
                "model": model,
                "voice": voice,
                "downloadedModel": self._store.downloaded_model(),
                "partialBytes": partial,
                "models": [
                    {
                        "id": m.id, "label": m.label, "diskMb": m.disk_mb, "ramMb": m.ram_mb, "speed": m.speed,
                        "recommended": m.id == recommended, "fitsMemory": fits_memory(m, available),
                    }
                    for m in POCKET_MODELS
                ],
                "voices": [{"id": v, "label": v.capitalize(), "licence": lic} for v, lic in POCKET_VOICES.items()],
                "memory": {"availableMb": available, "totalMb": self._memory.total_mb()},
                "task": self._task_snapshot(),
                "diskUsedMb": _mb(self._store.used_bytes()),
                "credit": CREDIT,
            }

    def _task_snapshot(self) -> Optional[dict]:
        t = self._task
        if t is None:
            return None
        now = t.ended if t.ended is not None else self._clock()
        percent: Optional[float]
        if t.estimated:
            percent = None if t.percent_hint is None else round(max(0.0, min(100.0, t.percent_hint)), 1)
        elif t.total > 0:
            percent = round(max(0.0, min(100.0, 100.0 * t.done / t.total)), 1)
        else:
            percent = None
        return {
            "kind": t.kind,
            "phase": t.phase,
            "status": t.status,
            "doneBytes": t.done,
            "totalBytes": t.total,
            "percent": percent,
            "estimated": t.estimated,
            "etaS": self._eta(t, now, percent) if t.status == "running" else None,
            "elapsedS": round(now - t.started, 1),
            "cancellable": t.cancellable and t.status == "running",
            "error": t.error,
            "errorKind": t.error_kind,
            "freedBytes": t.freed_bytes,
        }

    @staticmethod
    def _eta(t: _Task, now: float, percent: Optional[float]) -> Optional[int]:
        if t.estimated or t.phase != "downloading" or percent is None or t.total <= 0:
            return None
        if now - t.started < ETA_MIN_ELAPSED_S or percent < ETA_MIN_PERCENT:
            return None
        # Throughput over the last few seconds (moving window), not the average.
        window = [(ts, d) for ts, d in t.samples if now - ts <= ETA_WINDOW_S]
        if len(window) < 2 or window[-1][0] - window[0][0] <= 0:
            return None
        rate = (window[-1][1] - window[0][1]) / (window[-1][0] - window[0][0])
        if rate <= 0:
            return None
        return eta_round((t.total - t.done) / rate)

    # ------------------------------------------------------------ actions

    def install(self) -> dict:
        with self._lock:
            if self._busy():
                raise IllegalMove("Another Pocket task is already running.")
            if self._installer.is_installed():
                raise IllegalMove("The Pocket add-on is already installed.")
            blocker = self._installer.blocker()
            if blocker:
                raise IllegalMove(blocker)
            task = _Task("install", self._clock())
            task.estimated = True
            self._task = task
        self._runner.run(lambda: self._run_install(task))
        return self.status()

    def download(self, model: str, voice: str) -> dict:
        with self._lock:
            if self._busy():
                raise IllegalMove("Another Pocket task is already running.")
            if not self._installer.is_installed():
                raise IllegalMove("Install the Pocket add-on first.")
            if model not in MODEL_IDS:
                raise IllegalMove("That voice model is not available.")
            if voice not in POCKET_VOICES:
                raise IllegalMove("That voice is not available.")
            task = _Task("download", self._clock())
            self._task = task
        self._runner.run(lambda: self._run_download(task, model, voice))
        return self.status()

    def cancel(self) -> dict:
        with self._lock:
            t = self._task
            if t is None or t.status != "running":
                raise IllegalMove("Nothing is running to cancel.")
            if not t.cancellable:
                raise IllegalMove("This step can't be cancelled; it only takes a moment.")
            t.cancel.set()
        return self.status()

    def remove(self) -> dict:
        with self._lock:
            if self._busy():
                raise IllegalMove("Wait for the running task to finish, or cancel it, before removing Pocket.")
            installed = self._installer.is_installed()
            if not installed and self._store.used_bytes() == 0:
                raise IllegalMove("There is nothing to remove.")
            task = _Task("remove", self._clock())
            task.phase = "removing"
            task.cancellable = False
            self._task = task
        freed = self._store.used_bytes() + (self._installer.installed_bytes() if installed else 0)
        try:
            self._store.delete_all()
            if installed:
                self._installer.uninstall()
            self._on_removed()
            self._finish(task, "done", freed=freed)
        except PocketError as e:
            self._finish(task, "error", error=str(e), error_kind=e.kind)
        except Exception as e:  # noqa: BLE001 - report, never crash the server
            self._finish(task, "error", error=f"Removing Pocket failed ({_short(e)}). Try again.", error_kind="other")
        return self.status()

    # -------------------------------------------------------------- tasks

    def _finish(self, task: _Task, status: str, *, error: Optional[str] = None, error_kind: Optional[str] = None, freed: Optional[int] = None) -> None:
        with self._lock:
            task.status = status
            if status == "done" and task.kind == "download":
                task.estimated = False  # all bytes arrived: the figure is exact again
            task.error = error
            task.error_kind = error_kind
            task.freed_bytes = freed
            task.ended = self._clock()

    def _run_install(self, task: _Task) -> None:
        def progress(phase: str, percent: Optional[float]) -> None:
            with self._lock:
                task.phase = phase
                task.percent_hint = percent

        try:
            self._installer.install(progress, task.cancel)
            with self._lock:
                task.percent_hint = 100.0
            self._finish(task, "done")
        except Cancelled:
            self._finish(task, "cancelled")
        except PocketError as e:
            self._finish(task, "error", error=str(e), error_kind=e.kind)
        except Exception as e:  # noqa: BLE001
            self._finish(task, "error", error=f"The install stopped ({_short(e)}). Try again.", error_kind="other")

    def _run_download(self, task: _Task, model: str, voice: str) -> None:
        files = file_table(model, voice)
        try:
            sizes = self._downloader.file_sizes(files)
            task.total = sum(sizes[f.path] for f in files)
            existing = self._store.existing_bytes(files)
            done = {f.path: min(existing.get(f.path, 0), sizes[f.path]) for f in files}
            task.done = sum(done.values())
            remaining = task.total - task.done
            free = self._store.free_bytes()
            if free < remaining * 1.2:
                raise DiskFullError(int(remaining * 1.2), free)
            task.phase = "downloading"
            task.samples.append((self._clock(), task.done))
            for f in files:
                if task.cancel.is_set():
                    raise Cancelled()
                if done[f.path] >= sizes[f.path]:
                    continue

                def on_progress(n: int, f: PocketFile = f) -> None:
                    with self._lock:
                        done[f.path] = max(done[f.path], min(n, sizes[f.path]))  # monotonic
                        task.done = max(task.done, sum(done.values()))
                        task.samples.append((self._clock(), task.done))
                        while len(task.samples) > 2 and task.samples[0][0] < self._clock() - 2 * ETA_WINDOW_S:
                            task.samples.popleft()

                self._downloader.fetch(f, sizes[f.path], on_progress, task.cancel)
                with self._lock:
                    done[f.path] = sizes[f.path]
                    task.done = max(task.done, sum(done.values()))
            # Check the voice before the owner can switch to it.
            with self._lock:
                task.phase = "verifying"
                task.cancellable = False
                task.estimated = True
                task.percent_hint = None
            try:
                self._verifier.verify(model, voice)
            except Exception as e:  # noqa: BLE001
                self._store.delete_model(model)  # a corrupt file would fail every retry
                raise PocketError(f"The voice didn't pass the check ({_short(e)}). Try again.") from e
            for other in self._store.models_on_disk():
                if other != model:  # one model on disk at a time; the new one verified
                    self._store.delete_model(other)
            self._on_downloaded(model, voice)
            self._finish(task, "done")
        except Cancelled:
            self._finish(task, "cancelled")
        except PocketError as e:
            self._finish(task, "error", error=str(e), error_kind=e.kind)
        except Exception as e:  # noqa: BLE001
            self._finish(task, "error", error=f"The download stopped ({_short(e)}). Try again.", error_kind="other")


def _short(e: Exception) -> str:
    text = str(e).strip().splitlines()[0] if str(e).strip() else type(e).__name__
    return text[:120]
