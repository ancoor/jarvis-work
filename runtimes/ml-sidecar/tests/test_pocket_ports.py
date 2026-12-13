"""The real ports, driven by fakes: the Hugging Face downloader's progress and cancel, the on-disk
store, error mapping, and the uv installer. Nothing here imports pocket_tts, torch or the network."""
import errno
import threading

import pytest

from jarvis_sidecar import pocket_install
from jarvis_sidecar.pocket import REPO, Cancelled, OfflineError, PocketError, file_table
from jarvis_sidecar.pocket_install import BLOCKER_TEXT, UvInstaller
from jarvis_sidecar.pocket_tts_runtime import DirStore, HfDownloader, PsutilMemory, classify_download_error

class FakeResponse:
    def __init__(self, body, status=200):
        self.body, self.pos, self.status = body, 0, status

    def read(self, n):
        chunk = self.body[self.pos:self.pos + n]
        self.pos += len(chunk)
        return chunk

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class FakeNet:
    """Stands in for urlopen: serves `blob` honouring Range unless told not to."""

    def __init__(self, blob, honour_range=True, fail=None):
        self.blob, self.honour_range, self.fail, self.requests = blob, honour_range, fail, []

    def __call__(self, req, timeout):
        self.requests.append((req.full_url, req.get_header("Range")))
        if self.fail:
            raise self.fail
        rng = req.get_header("Range")
        if rng and self.honour_range:
            return FakeResponse(self.blob[int(rng.split("=")[1].rstrip("-")):], 206)
        return FakeResponse(self.blob, 200)


def small_chunks(monkeypatch, n=100):
    monkeypatch.setattr("jarvis_sidecar.pocket_tts_runtime.CHUNK", n)


def test_downloader_reports_absolute_bytes_from_the_open_repo_at_the_pinned_revision(tmp_path, monkeypatch):
    small_chunks(monkeypatch)
    store = DirStore(tmp_path)
    f = file_table("english_2m_2026-10", "eve")[0]
    net = FakeNet(b"x" * 400)
    seen = []
    HfDownloader(store, opener=net).fetch(f, 400, seen.append, threading.Event())
    assert seen == [0, 100, 200, 300, 400]
    url, rng = net.requests[0]
    assert url == f"https://huggingface.co/{REPO}/resolve/{f.revision}/{f.path}" and rng is None
    assert REPO == "kyutai/pocket-tts-without-voice-cloning"
    assert store.file_path(f).read_bytes() == b"x" * 400 and not store.part_path(f).exists()
    assert store.cache_dir("english_2m_2026-10") in store.file_path(f).parents  # one folder per model


def test_cancel_stops_at_once_keeps_the_part_file_and_the_next_try_resumes_with_a_range(tmp_path, monkeypatch):
    small_chunks(monkeypatch)
    store = DirStore(tmp_path)
    f = file_table("english_2m_2026-10", "eve")[0]
    blob = bytes(range(256)) * 2
    cancel = threading.Event()
    seen = []

    def on_progress(n):
        seen.append(n)
        if n >= 200:
            cancel.set()

    dl = HfDownloader(store, opener=FakeNet(blob))
    with pytest.raises(Cancelled):
        dl.fetch(f, len(blob), on_progress, cancel)
    assert max(seen) == 200 and store.part_path(f).stat().st_size == 200 and not store.file_path(f).exists()
    assert store.existing_bytes([f]) == {f.path: 200}
    # Press the same button again.
    net = FakeNet(blob)
    seen.clear()
    dl2 = HfDownloader(store, opener=net)
    dl2.fetch(f, len(blob), seen.append, threading.Event())
    assert net.requests[0][1] == "bytes=200-" and seen[0] == 200 and seen[-1] == len(blob)
    assert store.file_path(f).read_bytes() == blob  # the two halves join up exactly


def test_a_server_that_ignores_range_restarts_the_file_instead_of_corrupting_it(tmp_path, monkeypatch):
    small_chunks(monkeypatch)
    store = DirStore(tmp_path)
    f = file_table("english_2m_2026-10", "eve")[0]
    store.part_path(f).parent.mkdir(parents=True)
    store.part_path(f).write_bytes(b"junk" * 50)
    blob = b"abcdefgh" * 50
    HfDownloader(store, opener=FakeNet(blob, honour_range=False)).fetch(f, len(blob), lambda n: None, threading.Event())
    assert store.file_path(f).read_bytes() == blob


def test_a_short_download_is_an_error_and_keeps_what_arrived(tmp_path, monkeypatch):
    store = DirStore(tmp_path)
    f = file_table("english_2m_2026-10", "eve")[0]
    with pytest.raises(PocketError, match="came up short"):
        HfDownloader(store, opener=FakeNet(b"x" * 10)).fetch(f, 400, lambda n: None, threading.Event())
    assert store.part_path(f).stat().st_size == 10


def test_network_failures_during_fetch_are_mapped_to_words(tmp_path):
    import urllib.error

    store = DirStore(tmp_path)
    f = file_table("english_2m_2026-10", "eve")[0]
    with pytest.raises(OfflineError):
        HfDownloader(store, opener=FakeNet(b"", fail=urllib.error.URLError("getaddrinfo failed"))).fetch(f, 5, lambda n: None, threading.Event())
    server = urllib.error.HTTPError("u", 503, "Service Unavailable", {}, None)
    with pytest.raises(urllib.error.HTTPError):  # a server error is not "offline"; the manager words it
        HfDownloader(store, opener=FakeNet(b"", fail=server)).fetch(f, 5, lambda n: None, threading.Event())


@pytest.mark.parametrize("exc", [ConnectionError("x"), OSError("getaddrinfo failed"), TimeoutError("timed out")])
def test_offline_style_errors_become_the_offline_message(exc):
    assert isinstance(classify_download_error(exc), OfflineError)


def test_disk_full_and_cancel_and_other_errors_are_classified():
    full = classify_download_error(OSError(errno.ENOSPC, "No space left"))
    assert isinstance(full, PocketError) and "free space" in str(full)
    c = Cancelled()
    assert classify_download_error(c) is c
    other = RuntimeError("boom")
    assert classify_download_error(other) is other


def test_file_sizes_asks_each_pinned_revision_and_fails_loudly_on_a_moved_file(tmp_path):
    files = file_table("english_2m_2026-10", "eve")
    asked = []

    class Item:
        def __init__(self, path, size):
            self.path, self.size = path, size

    def paths_info(repo, paths, revision):
        asked.append((repo, tuple(paths), revision))
        return [Item(p, 10) for p in paths]

    sizes = HfDownloader(DirStore(tmp_path), paths_info=paths_info).file_sizes(files)
    assert sizes == {f.path: 10 for f in files}
    assert {a[2] for a in asked} == {f.revision for f in files} and all(a[0] == REPO for a in asked)
    gone = HfDownloader(DirStore(tmp_path), paths_info=lambda repo, paths, revision: [])
    with pytest.raises(PocketError, match="moved"):
        gone.file_sizes(files)
    offline = HfDownloader(DirStore(tmp_path), paths_info=lambda *a, **k: (_ for _ in ()).throw(ConnectionError("down")))
    with pytest.raises(OfflineError):
        offline.file_sizes(files)


def test_store_tracks_complete_files_partials_and_deletes_one_model_at_a_time(tmp_path):
    store = DirStore(tmp_path)
    files = file_table("english_2m_2026-10", "eve")
    assert store.downloaded_model() is None and store.used_bytes() == 0
    store.part_path(files[0]).parent.mkdir(parents=True)
    store.part_path(files[0]).write_bytes(b"x" * 50)
    assert store.existing_bytes(files) == {files[0].path: 50, files[1].path: 0, files[2].path: 0}
    for f in files[:2]:
        store.file_path(f).parent.mkdir(parents=True, exist_ok=True)
        store.file_path(f).write_bytes(b"y" * 10)
    assert store.downloaded_model() == "english_2m_2026-10" and store.models_on_disk() == ["english_2m_2026-10"]
    other = file_table("english_7m_2026-10", "eve")[0]
    store.file_path(other).parent.mkdir(parents=True)
    store.file_path(other).write_bytes(b"z")
    assert store.models_on_disk() == ["english_7m_2026-10", "english_2m_2026-10"]
    store.delete_model("english_2m_2026-10")
    assert store.models_on_disk() == ["english_7m_2026-10"] and store.downloaded_model() is None
    store.delete_all()
    assert not tmp_path.exists() or not any(tmp_path.iterdir())


def test_memory_probe_returns_plausible_numbers():
    m = PsutilMemory()
    assert 0 < m.available_mb() <= m.total_mb()


# ---- the uv installer, with a fake process ----


class FakeProc:
    def __init__(self, polls_until_exit=3, returncode=0):
        self.n, self.rc, self.killed = polls_until_exit, returncode, False
        self.returncode = None

    def poll(self):
        if self.killed:
            return -9
        self.n -= 1
        if self.n <= 0:
            self.returncode = self.rc
            return self.rc
        return None

    def kill(self):
        self.killed = True

    def wait(self):
        return None


class Run:
    def __init__(self, import_ok=True):
        self.calls, self.import_ok = [], import_ok

    def __call__(self, cmd, **kw):
        self.calls.append(cmd)
        rc = 0 if (cmd[1:3] != ["-I", "-c"] or self.import_ok) else 1

        class R:
            returncode = rc

        return R()


def installer(tmp_path, proc, *, run=None, installed=False, which=lambda n: "uv", sizes=None, platform="win32", frozen=False):
    sizes = iter(sizes or [0, 0, 100_000_000, 400_000_000, 700_000_000, 700_000_000])
    launched = []
    run = run or Run()
    inst = UvInstaller(
        python="py", which=which, popen=lambda cmd, **kw: (launched.append(cmd), proc)[1], run=run, site_dir=tmp_path,
        site_size=lambda p: next(sizes, 700_000_000), platform=platform, frozen=frozen, sleep=lambda s: None, installed=lambda: installed,
    )
    return inst, launched, run


def test_install_runs_uv_pip_install_for_this_interpreter_with_estimated_progress(tmp_path):
    inst, launched, run = installer(tmp_path, FakeProc(polls_until_exit=5))
    progress = []
    inst.install(lambda phase, pct: progress.append((phase, pct)), threading.Event())
    assert launched == [["uv", "pip", "install", "--python", "py", "pocket-tts>=4"]]
    assert "pocket-tts<3" not in " ".join(launched[0]) and "pipecat" not in " ".join(launched[0])
    pcts = [p for _, p in progress]
    assert pcts == sorted(pcts) and pcts[0] <= 10 and pcts[-1] == 100.0
    assert {ph for ph, _ in progress} >= {"resolving", "downloading", "installing"}
    assert any(c[1:3] == ["-I", "-c"] for c in run.calls)  # import checked in a subprocess


def test_linux_gets_the_cpu_torch_index_and_windows_does_not(tmp_path):
    inst, _, _ = installer(tmp_path, FakeProc(), platform="linux")
    assert inst.install_command() == ["uv", "pip", "install", "--python", "py", "--index", pocket_install.TORCH_CPU_INDEX, "pocket-tts>=4"]
    assert "--index" not in installer(tmp_path, FakeProc(), platform="win32")[0].install_command()


def test_cancel_kills_uv_and_removes_partial_packages(tmp_path):
    proc = FakeProc(polls_until_exit=100)
    inst, _, run = installer(tmp_path, proc)
    cancel = threading.Event()
    cancel.set()
    with pytest.raises(Cancelled):
        inst.install(lambda *a: None, cancel)
    assert proc.killed and any("uninstall" in c for c in run.calls)


def test_a_failed_install_reports_a_short_reason(tmp_path):
    inst, _, _ = installer(tmp_path, FakeProc(polls_until_exit=2, returncode=1))
    with pytest.raises(PocketError, match="install stopped"):
        inst.install(lambda *a: None, threading.Event())


def test_an_install_that_does_not_import_is_an_error(tmp_path):
    inst, _, _ = installer(tmp_path, FakeProc(), run=Run(import_ok=False))
    with pytest.raises(PocketError, match="did not start"):
        inst.install(lambda *a: None, threading.Event())


def test_blockers_are_plain_words_and_never_a_dead_button(tmp_path):
    assert installer(tmp_path, FakeProc(), which=lambda n: None)[0].blocker() == BLOCKER_TEXT  # no uv
    assert installer(tmp_path, FakeProc(), frozen=True)[0].blocker() == BLOCKER_TEXT  # packaged build
    assert installer(tmp_path / "missing", FakeProc())[0].blocker() == BLOCKER_TEXT  # venv not writable
    assert installer(tmp_path, FakeProc())[0].blocker() is None
    assert "-Pocket" in BLOCKER_TEXT
    inst, launched, _ = installer(tmp_path, FakeProc(), which=lambda n: None)
    with pytest.raises(PocketError):
        inst.install(lambda *a: None, threading.Event())
    assert launched == []


def test_uninstall_failure_asks_for_a_restart_in_words(tmp_path):
    class Bad(Run):
        def __call__(self, cmd, **kw):
            r = super().__call__(cmd, **kw)
            r.returncode = 1
            return r

    inst, _, _ = installer(tmp_path, FakeProc(), run=Bad())
    with pytest.raises(PocketError, match="Restart JARVIS"):
        inst.uninstall()
