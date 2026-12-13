"""Wake word (P3-04): "Hey Jarvis" via openWakeWord, opt-in, local only.

WakeDetector turns the model's per-chunk scores into activations: fire once
when the score crosses the threshold, then stay quiet for a cooldown so one
utterance can't trigger twice. VoiceProfile persists the owner's choices from
voice setup (wake word on/off, the trained speaker verifier) next to the
voice models."""
import json

from jarvis_sidecar.wake import VoiceProfile, WakeDetector


def test_fires_once_when_the_score_crosses_the_threshold():
    d = WakeDetector(threshold=0.5, cooldown_s=2.0)
    fired = [d.feed(s, at) for s, at in [(0.1, 0.00), (0.6, 0.08), (0.95, 0.16), (0.9, 0.24)]]
    assert fired == [False, True, False, False]


def test_stays_quiet_during_the_cooldown_then_can_fire_again():
    d = WakeDetector(threshold=0.5, cooldown_s=2.0)
    assert d.feed(0.9, 1.0) is True
    assert d.feed(0.9, 2.5) is False, "same 'Hey Jarvis' still decaying"
    assert d.feed(0.1, 2.9) is False
    assert d.feed(0.9, 3.1) is True, "a new utterance after the cooldown"


def test_below_threshold_never_fires():
    d = WakeDetector(threshold=0.5, cooldown_s=2.0)
    assert not any(d.feed(0.49, i * 0.08) for i in range(50))


def test_reset_clears_the_cooldown():
    d = WakeDetector(threshold=0.5, cooldown_s=2.0)
    d.feed(0.9, 0.0)
    d.reset()
    assert d.feed(0.9, 0.5) is True


def test_profile_defaults_to_wake_word_off_and_round_trips(tmp_path):
    p = VoiceProfile.load(tmp_path)
    assert p.wake_word is False and p.verifier is None and p.enrolled_at is None
    p.wake_word = True
    p.verifier = "verifier.pkl"
    p.enrolled_at = "2026-11-20T20:00:00Z"
    p.save(tmp_path)
    again = VoiceProfile.load(tmp_path)
    assert (again.wake_word, again.verifier, again.enrolled_at) == (True, "verifier.pkl", "2026-11-20T20:00:00Z")
    assert json.loads((tmp_path / "profile.json").read_text())["wake_word"] is True


def test_a_corrupt_profile_falls_back_to_defaults(tmp_path):
    (tmp_path / "profile.json").write_text("{not json")
    assert VoiceProfile.load(tmp_path).wake_word is False


def test_an_old_profile_without_speaking_voice_fields_loads_with_piper_defaults(tmp_path):
    (tmp_path / "profile.json").write_text(json.dumps({"wake_word": True, "interrupt": False, "verifier": "v.onnx", "threshold": 0.7}))
    p = VoiceProfile.load(tmp_path)
    assert (p.tts_engine, p.pocket_model, p.pocket_voice) == ("piper", "english", "eve")
    assert p.wake_word is True and p.interrupt is False and p.verifier == "v.onnx"


def test_speaking_voice_round_trips_and_bad_values_fall_back(tmp_path):
    VoiceProfile(tts_engine="pocket", pocket_model="english_2m_2026-10", pocket_voice="javert").save(tmp_path)
    p = VoiceProfile.load(tmp_path)
    assert (p.tts_engine, p.pocket_model, p.pocket_voice) == ("pocket", "english_2m_2026-10", "javert")
    (tmp_path / "profile.json").write_text(json.dumps({"tts_engine": "bark", "pocket_model": "x", "pocket_voice": "alba"}))
    p = VoiceProfile.load(tmp_path)
    assert (p.tts_engine, p.pocket_model, p.pocket_voice) == ("piper", "english", "eve")
