"""Where faster-whisper runs (ADR-0006).

``device="auto"`` picks CUDA whenever an NVIDIA GPU is present, even when the
CUDA runtime (cuBLAS 12) is not installed. The first transcription then fails.
So: CUDA only when a device exists *and* its libraries load; otherwise CPU.
``JARVIS_STT_DEVICE=cpu|cuda`` overrides.

The GPU path is optional: ``uv sync --extra gpu`` installs NVIDIA's cuBLAS
wheel, and ``add_nvidia_dll_dirs`` makes its DLLs findable on Windows.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Optional


def pick_stt_device(*, cuda_devices: int, cuda_libs_ok: bool, override: Optional[str] = None) -> tuple[str, str]:
    """(device, compute_type) for faster-whisper."""
    want_cuda = override == "cuda" or (override is None and cuda_devices > 0 and cuda_libs_ok)
    return ("cuda", "int8_float16") if want_cuda else ("cpu", "int8")


def add_nvidia_dll_dirs() -> None:  # pragma: no cover - machine only
    """Windows: put pip-installed NVIDIA runtime DLLs (site-packages/nvidia/*/bin)
    on the DLL search path so CTranslate2 can load cuBLAS."""
    if sys.platform != "win32":
        return
    for base in sys.path:
        nvidia = Path(base) / "nvidia"
        if nvidia.is_dir():
            for bin_dir in nvidia.glob("*/bin"):
                os.add_dll_directory(str(bin_dir))
                os.environ["PATH"] = str(bin_dir) + os.pathsep + os.environ.get("PATH", "")


def probe_stt_device() -> tuple[str, str]:  # pragma: no cover - machine only
    add_nvidia_dll_dirs()
    try:
        import ctranslate2

        devices = ctranslate2.get_cuda_device_count()
    except Exception:
        devices = 0
    libs_ok = False
    if devices > 0:
        try:
            import ctypes

            ctypes.CDLL("cublas64_12.dll" if sys.platform == "win32" else "libcublas.so.12")
            libs_ok = True
        except OSError:
            libs_ok = False
    override = os.environ.get("JARVIS_STT_DEVICE") or None
    return pick_stt_device(cuda_devices=devices, cuda_libs_ok=libs_ok, override=override)
