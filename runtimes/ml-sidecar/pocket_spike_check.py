"""Manual, machine-only check (not CI): real download, load, sample sentence and timing for Pocket TTS.

    uv run python pocket_spike_check.py [model] [voice]     # default: english_2m_2026-10 eve

Needs the add-on (`setup.ps1 -Voice -Pocket`) and the network. Downloads into a temporary folder
(so it never touches your installed voice files), prints the first-chunk latency and real-time
factor, and writes the sentence to pocket_check.wav next to this file.
"""
import sys
import tempfile
import time
import wave
from pathlib import Path

from jarvis_sidecar.pocket import ThreadRunner, PocketManager
from jarvis_sidecar.pocket_tts_runtime import DirStore, HfDownloader, PocketEngine, PocketHost, PocketVerifier, PsutilMemory
from jarvis_sidecar.pocket_install import UvInstaller

TEXT = "Good evening. Your calendar is clear until three, so I can read through the new documents with you now."


def main() -> int:
    model = sys.argv[1] if len(sys.argv) > 1 else "english_2m_2026-10"
    voice = sys.argv[2] if len(sys.argv) > 2 else "eve"
    root = Path(tempfile.mkdtemp(prefix="pocket-check-"))
    store = DirStore(root)
    host = PocketHost(PocketEngine(store, root), lambda: False)
    mgr = PocketManager(
        installer=UvInstaller(), downloader=HfDownloader(store), store=store, memory=PsutilMemory(),
        verifier=PocketVerifier(host), clock=time.monotonic, runner=ThreadRunner(), get_choice=lambda: ("piper", model, voice),
    )
    if not mgr.status()["installed"]:
        print("Pocket add-on is not installed here: run scripts/setup.ps1 -Voice -Pocket first.")
        return 1
    t0 = time.time()
    mgr.download(model, voice)
    while True:
        t = mgr.status()["task"]
        if t and t["status"] != "running":
            break
        if t:
            print(f"  {t['phase']}: {t['doneBytes'] / 1e6:.1f}/{t['totalBytes'] / 1e6:.1f} MB", end="\r")
        time.sleep(0.5)
    print(f"\ndownload and check: {t['status']} in {time.time() - t0:.1f}s {t['error'] or ''}")
    if t["status"] != "done":
        return 1
    engine = host.acquire(model)
    t = time.time()
    first, pcm = None, bytearray()
    for chunk in engine.stream(voice, TEXT):
        first = first if first is not None else time.time() - t
        pcm += chunk
    total, seconds = time.time() - t, len(pcm) / 2 / engine.sample_rate
    print(f"first chunk {first:.3f}s, total {total:.2f}s for {seconds:.2f}s of audio (real-time factor {total / seconds:.3f})")
    out = Path(__file__).with_name("pocket_check.wav")
    with wave.open(str(out), "wb") as w:
        w.setnchannels(1), w.setsampwidth(2), w.setframerate(engine.sample_rate), w.writeframes(bytes(pcm))
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
