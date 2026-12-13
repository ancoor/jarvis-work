"""Whisper device choice: CUDA only when a GPU exists AND its runtime loads;
otherwise CPU. Regression: device="auto" picked CUDA on a laptop with an RTX
3050 but no cuBLAS, and transcription failed on the first utterance."""
from jarvis_sidecar.voice_device import pick_stt_device


def test_gpu_with_loadable_cuda_runtime_uses_cuda():
    assert pick_stt_device(cuda_devices=1, cuda_libs_ok=True) == ("cuda", "int8_float16")


def test_gpu_without_cublas_falls_back_to_cpu():
    assert pick_stt_device(cuda_devices=1, cuda_libs_ok=False) == ("cpu", "int8")


def test_no_gpu_uses_cpu():
    assert pick_stt_device(cuda_devices=0, cuda_libs_ok=True) == ("cpu", "int8")


def test_explicit_override_wins():
    assert pick_stt_device(cuda_devices=1, cuda_libs_ok=True, override="cpu") == ("cpu", "int8")
    assert pick_stt_device(cuda_devices=0, cuda_libs_ok=False, override="cuda") == ("cuda", "int8_float16")
