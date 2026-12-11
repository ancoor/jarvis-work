"""Exit when the app that started us is gone.

A hard kill of the desktop app (crash, Task Manager, a dev restart) skips its tidy-up,
which used to leave stray sidecars running and holding memory. The app passes its pid in
JARVIS_PARENT_PID; we poll it and exit if it disappears. Never calls os.kill(pid, 0) on
Windows, where that would terminate the process.
"""
from __future__ import annotations

import os
import sys
import threading
from typing import Callable, Optional


def pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if sys.platform == "win32":
        import ctypes

        k32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        handle = k32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return False
        try:
            code = ctypes.c_ulong()
            return bool(k32.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == 259  # STILL_ACTIVE
        finally:
            k32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def watch_parent(
    pid: Optional[int],
    *,
    interval_s: float = 2.0,
    alive: Callable[[int], bool] = pid_alive,
    on_gone: Callable[[], None] = lambda: os._exit(0),
) -> Optional[threading.Thread]:
    """Start a daemon thread that calls ``on_gone`` once ``pid`` is no longer running."""
    if not pid:
        return None
    stop = threading.Event()

    def run() -> None:
        while not stop.wait(interval_s):
            if not alive(pid):
                on_gone()
                return

    t = threading.Thread(target=run, name="parent-watch", daemon=True)
    t.start()
    return t


def watch_from_env() -> Optional[threading.Thread]:
    raw = os.environ.get("JARVIS_PARENT_PID", "")
    return watch_parent(int(raw)) if raw.isdigit() else None
