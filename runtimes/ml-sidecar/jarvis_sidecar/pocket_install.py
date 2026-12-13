"""Install the Pocket add-on into the sidecar's own Python environment.

One implementation, two callers: the in-app "Install" button (through
``PocketManager``) and ``setup.ps1 -Voice -Pocket`` / ``setup.sh --voice
--pocket`` (``python -m jarvis_sidecar.pocket_install``).

It runs ``uv pip install --python <this interpreter> "pocket-tts>=4"``, so it
needs ``uv`` on PATH and a writable environment. A packaged build with no
Python, or a read-only environment, reports a plain-words blocker instead of
offering a button that cannot work. Never ``pipecat-ai[pocket-tts]`` (it pins
``pocket-tts<3``).
"""
from __future__ import annotations

import importlib
import importlib.metadata
import importlib.util
import os
import shutil
import subprocess
import sys
import sysconfig
import tempfile
import threading
import time
from pathlib import Path
from typing import Callable, Optional

from .pocket import Cancelled, PocketError

REQUIREMENT = "pocket-tts>=4"
UNINSTALL = ("pocket-tts", "torch")
TORCH_CPU_INDEX = "https://download.pytorch.org/whl/cpu"
EXPECTED_BYTES = 700_000_000  # about what the add-on adds to the environment
BLOCKER_TEXT = "This copy of JARVIS can't add the Pocket voice by itself. Run the setup script with -Pocket, then reopen JARVIS."


def _dir_size(path: Path, budget_s: float = 1.5) -> int:
    total = 0
    deadline = time.monotonic() + budget_s
    for root, _dirs, files in os.walk(path):
        for name in files:
            try:
                total += os.path.getsize(os.path.join(root, name))
            except OSError:
                pass
        if time.monotonic() > deadline:
            break
    return total


class UvInstaller:
    def __init__(
        self,
        *,
        python: str = sys.executable,
        which: Callable[[str], Optional[str]] = shutil.which,
        popen: Callable[..., "subprocess.Popen"] = subprocess.Popen,
        run: Callable[..., "subprocess.CompletedProcess"] = subprocess.run,
        site_dir: Optional[Path] = None,
        site_size: Callable[[Path], int] = _dir_size,
        platform: str = sys.platform,
        frozen: bool = bool(getattr(sys, "frozen", False)),
        poll_s: float = 0.5,
        sleep: Callable[[float], None] = time.sleep,
        installed: Optional[Callable[[], bool]] = None,
    ) -> None:
        self._python = python
        self._which = which
        self._popen = popen
        self._run = run
        self._site = site_dir or Path(sysconfig.get_paths()["purelib"])
        self._site_size = site_size
        self._platform = platform
        self._frozen = frozen
        self._poll_s = poll_s
        self._sleep = sleep
        self._installed = installed

    # ----------------------------------------------------------- queries

    def blocker(self) -> Optional[str]:
        if self._frozen or not self._which("uv") or not os.access(self._site, os.W_OK):
            return BLOCKER_TEXT
        return None

    def is_installed(self) -> bool:
        if self._installed is not None:
            return self._installed()
        importlib.invalidate_caches()
        return importlib.util.find_spec("pocket_tts") is not None and importlib.util.find_spec("torch") is not None

    def installed_bytes(self) -> int:
        total = 0
        for name in UNINSTALL:
            try:
                dist = importlib.metadata.distribution(name)
            except importlib.metadata.PackageNotFoundError:
                continue
            for f in dist.files or []:
                try:
                    total += os.path.getsize(dist.locate_file(f))
                except OSError:
                    pass
        return total

    # ----------------------------------------------------------- actions

    def _command(self, *args: str) -> list[str]:
        return [self._which("uv") or "uv", "pip", *args, "--python", self._python]

    def install_command(self) -> list[str]:
        cmd = self._command("install")
        if self._platform.startswith("linux"):
            cmd += ["--index", TORCH_CPU_INDEX]  # CPU-only torch; PyPI's Linux wheel pulls CUDA
        return [*cmd, REQUIREMENT]

    def install(self, on_progress: Callable[[str, Optional[float]], None], cancel: threading.Event) -> None:
        blocker = self.blocker()
        if blocker:
            raise PocketError(blocker)
        baseline = self._site_size(self._site)
        on_progress("resolving", 5.0)
        with tempfile.TemporaryFile() as log:
            proc = self._popen(self.install_command(), stdout=log, stderr=subprocess.STDOUT)
            while proc.poll() is None:
                if cancel.is_set():
                    proc.kill()
                    proc.wait()
                    self._cleanup_partial()
                    raise Cancelled()
                grown = max(0, self._site_size(self._site) - baseline)
                if grown <= 0:
                    on_progress("resolving", 10.0)
                else:
                    # Estimated from how much the environment has grown, never a false exact figure.
                    frac = min(1.0, grown / EXPECTED_BYTES)
                    on_progress("downloading" if frac < 0.85 else "installing", 10.0 + 75.0 * frac)
                self._sleep(self._poll_s)
            if proc.returncode != 0:
                log.seek(0)
                tail = log.read().decode("utf-8", "replace").strip().splitlines()[-1:] or ["unknown error"]
                self._cleanup_partial()
                raise PocketError(f"The install stopped ({tail[0][:120]}). Try again.")
        on_progress("installing", 90.0)
        self._verify_import()
        on_progress("installing", 100.0)

    def _cleanup_partial(self) -> None:
        """Best effort: take out what a killed install left, so state is not_installed."""
        if self.is_installed():
            return  # a complete install; leave it
        try:
            self._run([*self._command("uninstall"), *UNINSTALL], capture_output=True, timeout=120)
        except Exception:  # noqa: BLE001
            pass

    def _verify_import(self) -> None:
        importlib.invalidate_caches()
        out = self._run([self._python, "-I", "-c", "import pocket_tts, torch"], capture_output=True, timeout=180)
        if out.returncode != 0:
            raise PocketError("The add-on installed but did not start. Try again, or run the setup script with -Pocket.")

    def uninstall(self) -> None:
        out = self._run([*self._command("uninstall"), *UNINSTALL], capture_output=True, timeout=300)
        if out.returncode != 0:
            raise PocketError(
                "The voice files were removed, but the add-on is still in use. Restart JARVIS and press Remove again."
            )


def main() -> int:
    installer = UvInstaller()
    if installer.is_installed():
        print("Pocket voice add-on already installed; finish in Voice settings.")
        return 0
    last: dict = {}

    def show(phase: str, percent: Optional[float]) -> None:
        if (phase, int((percent or 0) // 10)) != last.get("k"):
            last["k"] = (phase, int((percent or 0) // 10))
            print(f"  {phase}... about {int(percent or 0)}%", flush=True)

    try:
        installer.install(show, threading.Event())
    except PocketError as e:
        print(str(e), file=sys.stderr)
        return 1
    print("Pocket voice add-on installed; finish in Voice settings.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
