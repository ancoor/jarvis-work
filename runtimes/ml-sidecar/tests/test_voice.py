"""Parity tests for the sidecar voice reducer (mirrors @jarvis/voice)."""
from jarvis_sidecar.voice import reduce, probe, require_voice_stack, VoiceConfig, VoiceUnavailable
import pytest


def test_activate_from_idle_arms_capture():
    t = reduce("idle", {"type": "activate", "source": "wake_word"})
    assert t.state == "listening"
    assert t.effects == ("start_capture",)


def test_final_transcript_begins_generation():
    t = reduce("listening", {"type": "final_transcript", "text": "hello"})
    assert t.state == "thinking"
    assert sorted(t.effects) == ["begin_generation", "stop_capture"]


def test_empty_final_transcript_returns_idle():
    t = reduce("listening", {"type": "final_transcript", "text": "   "})
    assert t.state == "idle"
    assert "begin_generation" not in t.effects


def test_barge_in_from_speaking_cuts_playback_and_listens():
    t = reduce("speaking", {"type": "barge_in"})
    assert t.state == "listening"
    assert sorted(t.effects) == ["start_capture", "stop_playback"]


def test_barge_in_from_thinking_cancels_generation():
    t = reduce("thinking", {"type": "barge_in"})
    assert t.state == "listening"
    assert sorted(t.effects) == ["cancel_generation", "start_capture"]


def test_error_surfaces_cue_and_tears_down():
    t = reduce("speaking", {"type": "error", "code": "stt_failed", "message": "x"})
    assert t.state == "idle"
    assert "play_error" in t.effects and "stop_playback" in t.effects


def test_speaking_ignores_activation():
    t = reduce("speaking", {"type": "activate", "source": "hotkey"})
    assert t.state == "speaking"
    assert t.effects == ()


def test_full_turn_cycle():
    state = "idle"
    seq = [
        {"type": "activate", "source": "hotkey"},
        {"type": "vad_speech_start"},
        {"type": "vad_speech_end"},
        {"type": "final_transcript", "text": "what is the time"},
        {"type": "llm_first_token"},
        {"type": "tts_start"},
        {"type": "tts_done"},
    ]
    seen = []
    for e in seq:
        t = reduce(state, e)
        state = t.state
        seen.extend(t.effects)
    assert state == "idle"
    assert "begin_generation" in seen


def test_probe_reports_missing_without_raising():
    def importer(name):
        if name in ("pipecat", "pyaudio"):
            raise ImportError(name)

    cfg = probe(importer)
    assert isinstance(cfg, VoiceConfig)
    assert cfg.missing == ["pipecat", "pyaudio"]
    assert probe(lambda _name: None).missing == []


def test_require_voice_stack_names_what_is_missing():
    with pytest.raises(VoiceUnavailable) as ei:
        require_voice_stack(VoiceConfig(missing=["pipecat", "pyaudio"]))
    assert "not installed" in str(ei.value) and "pyaudio" in str(ei.value)
    require_voice_stack(VoiceConfig())  # nothing missing: no error


# --- P3-08 latency trace -----------------------------------------------------

def test_trace_line_is_the_jsonl_row_the_latency_report_reads():
    import json
    from jarvis_sidecar.voice import trace_line

    row = json.loads(trace_line({"type": "activate", "source": "hotkey"}, 1234.5678))
    assert row == {"at": 1234.568, "event": {"type": "activate", "source": "hotkey"}}
    assert "\n" not in trace_line({"type": "tts_start"}, 1.0)


def test_trace_line_never_writes_what_the_user_said():
    from jarvis_sidecar.voice import trace_line

    for kind in ("partial_transcript", "final_transcript"):
        line = trace_line({"type": kind, "text": "my bank pin is 4321"}, 5.0)
        assert "4321" not in line and "bank" not in line
        assert f'"type":"{kind}"' in line
    err = trace_line({"type": "error", "code": "stt_failed", "message": "could not hear: my bank pin"}, 6.0)
    assert "bank" not in err and '"code":"stt_failed"' in err
