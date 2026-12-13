"""/voice control channel (ADR-0006). The shell sends VoiceEvents and speak
commands; the sidecar answers with {state, effects, event} for every
transition, including ones the audio pipeline raises on its own. The channel
opens the real microphone, so it requires the sidecar token and allows one
session at a time."""
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from jarvis_sidecar import server
from jarvis_sidecar.voice_session import VoiceSessionCore

TOKEN = "t0k"


class NullAudio:
    def __init__(self):
        self.calls = []

    def set_mic(self, open_):
        self.calls.append(("mic", open_))

    def speak(self, text):
        self.calls.append(("speak", text))

    def end_speech(self):
        self.calls.append(("end_speech",))

    def interrupt(self):
        self.calls.append(("interrupt",))


@pytest.fixture
def opened(monkeypatch):
    state = {"audio": NullAudio()}

    async def open_session(send, trace):
        core = VoiceSessionCore(state["audio"], send, trace=trace)
        state["core"] = core

        async def stop():
            state["stopped"] = True

        return core, stop

    monkeypatch.setattr(server, "open_voice_session", open_session)
    monkeypatch.setattr(server, "_TOKEN", TOKEN)
    return state


def test_events_and_speak_commands_drive_one_session(opened):
    with TestClient(server.app) as client, client.websocket_connect(f"/voice?token={TOKEN}") as ws:
        ws.send_json({"type": "activate", "source": "hotkey"})
        assert ws.receive_json() == {"state": "listening", "effects": ["start_capture"], "event": {"type": "activate", "source": "hotkey"}}

        # The pipeline (not the shell) finalises the turn.
        opened["core"].on_frame("TranscriptionFrame", "hello")
        msg = ws.receive_json()
        assert msg["state"] == "thinking" and msg["event"] == {"type": "final_transcript", "text": "hello"}

        ws.send_json({"type": "speak", "text": "Hi there."})
        assert ws.receive_json()["event"]["type"] == "llm_first_token"
        ws.send_json({"type": "speak_end"})
        opened["core"].on_frame("BotStartedSpeakingFrame")
        assert ws.receive_json()["event"]["type"] == "tts_start"
        opened["core"].on_frame("LLMFullResponseEndFrame")
        opened["core"].on_frame("BotStoppedSpeakingFrame")
        done = ws.receive_json()
        assert done["event"]["type"] == "tts_done" and done["state"] == "idle"
    assert ("speak", "Hi there.") in opened["audio"].calls
    assert opened.get("stopped"), "the session is torn down when the shell disconnects"


def test_a_malformed_message_is_answered_with_an_error_and_the_session_survives(opened):
    with TestClient(server.app) as client, client.websocket_connect(f"/voice?token={TOKEN}") as ws:
        ws.send_text("not json")
        err = ws.receive_json()
        assert err["event"]["type"] == "error" and err["event"]["code"] == "bad_message"
        ws.send_json(["also", "not", "an", "object"])
        assert ws.receive_json()["event"]["code"] == "bad_message"
        ws.send_json({"type": "activate", "source": "hotkey"})
        assert ws.receive_json()["state"] == "listening"


def test_a_runtime_that_fails_to_start_reports_why(monkeypatch):
    async def broken(send, trace):
        raise RuntimeError("no input device")

    monkeypatch.setattr(server, "open_voice_session", broken)
    monkeypatch.setattr(server, "_TOKEN", TOKEN)
    with TestClient(server.app) as client, client.websocket_connect(f"/voice?token={TOKEN}") as ws:
        msg = ws.receive_json()
        assert msg["state"] == "idle" and msg["effects"] == ["play_error"]
        assert msg["event"]["code"] == "voice_unavailable" and "no input device" in msg["event"]["message"]
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()


def test_only_one_session_owns_the_microphone(opened):
    with TestClient(server.app) as client, client.websocket_connect(f"/voice?token={TOKEN}") as first:
        first.send_json({"type": "activate", "source": "hotkey"})
        first.receive_json()
        with client.websocket_connect(f"/voice?token={TOKEN}") as second:
            with pytest.raises(WebSocketDisconnect) as ei:
                second.receive_json()
            assert ei.value.code == 1013
    # Once the first closes, a new session may start.
    with TestClient(server.app) as client, client.websocket_connect(f"/voice?token={TOKEN}") as again:
        again.send_json({"type": "activate", "source": "hotkey"})
        assert again.receive_json()["state"] == "listening"


@pytest.mark.parametrize("configured, presented", [(TOKEN, "nope"), (None, "")])
def test_the_microphone_channel_requires_the_sidecar_token(monkeypatch, configured, presented):
    monkeypatch.setattr(server, "_TOKEN", configured)
    with TestClient(server.app) as client, client.websocket_connect(f"/voice?token={presented}") as ws:
        with pytest.raises(WebSocketDisconnect) as ei:
            ws.receive_json()
        assert ei.value.code == 1008
