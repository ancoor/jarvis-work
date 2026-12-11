"""Wake word (P3-04, ADR-0007): "Hey Jarvis" via openWakeWord.

Opt-in. While JARVIS is idle and the wake word is on, mic audio is scored
locally by the pretrained ``hey_jarvis`` model (plus, after voice setup, a
verifier trained on the owner's own recordings). Audio is processed in memory
and never stored or sent anywhere.

Pure pieces here; the openWakeWord model itself is loaded by the runtime.
"""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Optional

WAKE_MODEL = "hey_jarvis_v0.1"


class WakeDetector:
    """Scores in, activations out: fire on crossing ``threshold``, then ignore
    further crossings for ``cooldown_s`` (one utterance scores high for several
    chunks)."""

    def __init__(self, threshold: float = 0.5, cooldown_s: float = 2.0) -> None:
        self._threshold = threshold
        self._cooldown = cooldown_s
        self._last: Optional[float] = None

    def feed(self, score: float, at: float) -> bool:
        if score < self._threshold:
            return False
        if self._last is not None and at - self._last < self._cooldown:
            return False
        self._last = at
        return True

    def reset(self) -> None:
        self._last = None


@dataclass
class VoiceProfile:
    """The owner's voice setup, stored as profile.json in the voice models dir."""

    wake_word: bool = False
    interrupt: bool = True  # talk over JARVIS to cut in (use headphones if your speakers echo)
    verifier: Optional[str] = None  # file name of the trained speaker verifier
    threshold: Optional[float] = None  # personal wake threshold from voice setup
    enrolled_at: Optional[str] = None

    @classmethod
    def load(cls, directory: Path) -> "VoiceProfile":
        try:
            data = json.loads((Path(directory) / "profile.json").read_text(encoding="utf-8"))
            return cls(
                wake_word=bool(data.get("wake_word", False)),
                interrupt=bool(data.get("interrupt", True)),
                verifier=data.get("verifier") or None,
                threshold=float(data["threshold"]) if data.get("threshold") is not None else None,
                enrolled_at=data.get("enrolled_at") or None,
            )
        except (OSError, ValueError, AttributeError):
            return cls()

    def save(self, directory: Path) -> None:
        path = Path(directory) / "profile.json"
        path.write_text(json.dumps(asdict(self), indent=2), encoding="utf-8")
