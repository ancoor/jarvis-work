"""Fake ports for PocketManager: no network, no model, no subprocess."""
import threading

from jarvis_sidecar.pocket import Cancelled, InlineRunner, PocketManager

MB = 1_000_000


class FakeClock:
    def __init__(self):
        self.t = 100.0

    def __call__(self):
        return self.t

    def advance(self, s):
        self.t += s


class FakeInstaller:
    def __init__(self, installed=False, blocker=None):
        self.installed = installed
        self._blocker = blocker
        self.steps = [("resolving", 10.0), ("downloading", 50.0), ("installing", 90.0)]
        self.fail = None
        self.cancel_after = None
        self.uninstalled = False
        self.footprint = 700 * MB

    def blocker(self):
        return self._blocker

    def is_installed(self):
        return self.installed

    def installed_bytes(self):
        return self.footprint

    def install(self, on_progress, cancel):
        for i, (phase, pct) in enumerate(self.steps):
            on_progress(phase, pct)
            if self.cancel_after == i:
                cancel.set()
            if cancel.is_set():
                raise Cancelled()
        if self.fail:
            raise self.fail
        self.installed = True

    def uninstall(self):
        self.installed = False
        self.uninstalled = True


class FakeStore:
    """Files by (model, path) -> bytes complete; partial by (model, path) -> bytes."""

    def __init__(self, free=10_000 * MB):
        self.free = free
        self.complete = {}
        self.partial = {}
        self.deleted = []
        self.wiped = False

    def free_bytes(self):
        return self.free

    def used_bytes(self):
        return sum(self.complete.values()) + sum(self.partial.values())

    def existing_bytes(self, files):
        return {f.path: self.complete.get((f.model, f.path), self.partial.get((f.model, f.path), 0)) for f in files}

    def downloaded_model(self):
        for model in ("english", "english_7m_2026-10", "english_2m_2026-10"):
            have = {p for (m, p) in self.complete if m == model}
            if f"languages/{model}/model.safetensors" in have and any("tokenizer" in p for p in have):
                return model
        return None

    def models_on_disk(self):
        return sorted({m for (m, _p) in {**self.complete, **self.partial}})

    def delete_model(self, model_id):
        self.deleted.append(model_id)
        self.complete = {k: v for k, v in self.complete.items() if k[0] != model_id}
        self.partial = {k: v for k, v in self.partial.items() if k[0] != model_id}

    def delete_all(self):
        self.wiped = True
        self.complete.clear()
        self.partial.clear()


class FakeDownloader:
    """Scripted: each file is `size` bytes delivered in `steps` ticks of `tick_s` seconds."""

    def __init__(self, store, clock, sizes=None, steps=10, tick_s=1.0):
        self.store = store
        self.clock = clock
        self.sizes = sizes or {}
        self.steps = steps
        self.tick_s = tick_s
        self.raise_at = None  # (file index, exception)
        self.cancel_at_tick = None  # (file index, tick) -> sets the cancel event
        self.size_error = None
        self.fetched = []
        self.net_calls = 0

    def file_sizes(self, files):
        self.net_calls += 1
        if self.size_error:
            raise self.size_error
        return {f.path: self.sizes.get(f.path, self._default(f)) for f in files}

    @staticmethod
    def _default(f):
        if f.path.endswith("model.safetensors"):
            return 100 * MB
        if "embeddings" in f.path:
            return 6 * MB
        return 1 * MB

    def fetch(self, file, size, on_progress, cancel):
        idx = len(self.fetched)
        self.fetched.append(file.path)
        start = self.store.partial.get((file.model, file.path), 0)  # resume
        for tick in range(1, self.steps + 1):
            n = max(start, size * tick // self.steps)
            self.clock.advance(self.tick_s)
            on_progress(n)
            self.store.partial[(file.model, file.path)] = n
            if self.raise_at and self.raise_at[0] == idx and tick == self.steps // 2:
                raise self.raise_at[1]
            if self.cancel_at_tick == (idx, tick):
                cancel.set()
            if cancel.is_set():
                raise Cancelled()
        self.store.partial.pop((file.model, file.path), None)
        self.store.complete[(file.model, file.path)] = size


class FakeMemory:
    def __init__(self, available=8000, total=16000):
        self.available = available
        self.total = total

    def available_mb(self):
        return self.available

    def total_mb(self):
        return self.total


class FakeVerifier:
    def __init__(self):
        self.calls = []
        self.fail = None

    def verify(self, model_id, voice):
        self.calls.append((model_id, voice))
        if self.fail:
            raise self.fail


def make_manager(*, installed=True, free=10_000 * MB, blocker=None, **kw):
    clock = FakeClock()
    store = FakeStore(free=free)
    h = {
        "clock": clock, "store": store, "installer": FakeInstaller(installed=installed, blocker=blocker),
        "downloader": FakeDownloader(store, clock), "memory": FakeMemory(), "verifier": FakeVerifier(),
        "choice": ["piper", "english", "eve"], "downloaded": [], "removed": [],
    }
    h["mgr"] = PocketManager(
        installer=h["installer"], downloader=h["downloader"], store=store, memory=h["memory"], verifier=h["verifier"],
        clock=clock, runner=InlineRunner(), get_choice=lambda: tuple(h["choice"]),
        on_downloaded=lambda m, v: (h["downloaded"].append((m, v)), h["choice"].__setitem__(slice(1, 3), [m, v])),
        on_removed=lambda: (h["removed"].append(True), h["choice"].__setitem__(0, "piper")), **kw,
    )
    return h
