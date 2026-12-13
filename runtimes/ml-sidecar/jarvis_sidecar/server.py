"""FastAPI server exposing the ML sidecar on 127.0.0.1 (spec 2.3).

Endpoints:
  GET  /health            -> {"ok": true}
  POST /parse             -> ParsedDocument  (multipart: file; form: media_type)
  GET  /voice/pocket/status                       -> Pocket setup snapshot
  POST /voice/pocket/{install,download,cancel,remove}  -> the snapshot after the action

The backend spawns this with a loopback port; it is never exposed off-host.
Auth: a shared token in the JARVIS_SIDECAR_TOKEN env var, checked per request,
so only the backend that launched it can call it.
"""
from __future__ import annotations

import asyncio
import json
import os
from typing import Optional

from pydantic import BaseModel

from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from .parse import parse
from .pocket import IllegalMove, PocketManager
from .voice import probe as voice_probe
from .voice_session import COMMANDS, VoiceSessionCore

app = FastAPI(title="JARVIS ML sidecar", docs_url=None, redoc_url=None)
# The desktop panel calls the voice setup endpoints from its webview (a different origin than 127.0.0.1:<port>), with an
# Authorization header, so the browser sends a preflight first. Only the app's own origins are allowed; the bearer token
# is still what protects every endpoint.
APP_ORIGINS = ["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost", "http://localhost:5173", "http://127.0.0.1:5173"]
app.add_middleware(CORSMiddleware, allow_origins=APP_ORIGINS, allow_methods=["GET", "POST", "DELETE", "OPTIONS"], allow_headers=["Authorization", "Content-Type"], max_age=600)
_TOKEN = os.environ.get("JARVIS_SIDECAR_TOKEN")


def _auth(authorization: Optional[str]) -> None:
    if _TOKEN and authorization != f"Bearer {_TOKEN}":
        raise HTTPException(status_code=401, detail="unauthorized")


@app.get("/health")
def health() -> dict:
    return {"ok": True}


@app.post("/parse")
async def parse_endpoint(
    file: UploadFile = File(...),
    media_type: str = Form(...),
    authorization: Optional[str] = Header(default=None),
) -> dict:
    _auth(authorization)
    data = await file.read()
    doc = parse(file.filename or "upload", media_type, data)
    return {"text": doc.text, "pageCount": doc.page_count, "title": doc.title}


@app.get("/voice/probe")
def voice_availability(authorization: Optional[str] = Header(default=None)) -> dict:
    """Report whether the local voice stack is installed, for capability gating."""
    _auth(authorization)
    cfg = voice_probe()
    return {"available": not cfg.missing, "missing": cfg.missing, "sttModel": cfg.stt_model, "ttsVoice": cfg.tts_voice}


# ---- Pocket voice setup (long jobs live here, not on the voice socket) ----

_pocket: Optional[PocketManager] = None
_session: Optional[tuple] = None  # (core, loop) of the open voice session, if any


def _profile_dir():
    from .pocket_tts_runtime import pocket_root  # noqa: F401  (keeps voices_dir import lazy)
    from .voice_runtime import voices_dir

    return voices_dir() / "wakeword"


def _pocket_choice() -> tuple[str, str, str]:
    if _session is not None:
        return _session[0].tts_saved
    from .wake import VoiceProfile

    p = VoiceProfile.load(_profile_dir())
    return p.tts_engine, p.pocket_model, p.pocket_voice


def _persist_profile(**changes) -> None:
    from .wake import VoiceProfile

    d = _profile_dir()
    d.mkdir(parents=True, exist_ok=True)
    p = VoiceProfile.load(d)
    for k, v in changes.items():
        setattr(p, k, v)
    p.save(d)


def _push_to_session(cmd: dict) -> None:
    """Tell the live voice session (on its own thread) about a change made here."""
    sess = _session
    if sess is not None:
        core, loop = sess
        loop.call_soon_threadsafe(core.on_command, cmd)


def _pocket_downloaded(model: str, voice: str) -> None:
    _persist_profile(pocket_model=model, pocket_voice=voice)
    _push_to_session({"type": "set_tts", "engine": _pocket_choice()[0], "model": model, "voice": voice})


def _pocket_removed() -> None:
    _persist_profile(tts_engine="piper")
    _push_to_session({"type": "set_tts", "engine": "piper"})


def get_pocket() -> PocketManager:
    global _pocket
    if _pocket is None:
        from .pocket_tts_runtime import build_manager

        _pocket = build_manager(get_choice=_pocket_choice, on_downloaded=_pocket_downloaded, on_removed=_pocket_removed)
    return _pocket


class PocketDownload(BaseModel):
    model: str
    voice: str


def _pocket_action(fn) -> dict:
    try:
        return fn()
    except IllegalMove as e:
        raise HTTPException(status_code=409, detail=str(e))


@app.get("/voice/pocket/status")
def pocket_status(authorization: Optional[str] = Header(default=None)) -> dict:
    _auth(authorization)
    return get_pocket().status()


@app.post("/voice/pocket/install")
def pocket_install(authorization: Optional[str] = Header(default=None)) -> dict:
    _auth(authorization)
    return _pocket_action(get_pocket().install)


@app.post("/voice/pocket/download")
def pocket_download(body: PocketDownload, authorization: Optional[str] = Header(default=None)) -> dict:
    _auth(authorization)
    return _pocket_action(lambda: get_pocket().download(body.model, body.voice))


@app.post("/voice/pocket/cancel")
def pocket_cancel(authorization: Optional[str] = Header(default=None)) -> dict:
    _auth(authorization)
    return _pocket_action(get_pocket().cancel)


@app.post("/voice/pocket/remove")
def pocket_remove(authorization: Optional[str] = Header(default=None)) -> dict:
    _auth(authorization)
    return _pocket_action(get_pocket().remove)


class _NullAudio:
    """Audio port when the voice extra isn't installed: the turn protocol still
    works (coverage reports voice as gated), nothing is captured or played."""

    def set_mic(self, open_: bool) -> None: ...
    def speak(self, text: str) -> None: ...
    def end_speech(self) -> None: ...
    def interrupt(self) -> None: ...


async def open_voice_session(send, trace):
    """Start a voice session: the Pipecat runtime when the stack is installed
    (ADR-0006), else a protocol-only session. Returns (core, async stop)."""
    cfg = voice_probe()
    if not cfg.missing:
        from .voice_runtime import start_voice_runtime

        runtime = await start_voice_runtime(cfg, send, trace=trace)
        return runtime.core, runtime.stop

    async def stop() -> None:
        return None

    return VoiceSessionCore(_NullAudio(), send, trace=trace), stop


_voice_busy = False


def _voice_error(state: str, code: str, message: str, effects: list[str] | None = None) -> dict:
    return {"state": state, "effects": effects or [], "event": {"type": "error", "code": code, "message": message}}


@app.websocket("/voice")
async def voice_ws(ws: WebSocket) -> None:
    """Turn-taking channel (ADR-0006). The shell sends VoiceEvents (activate,
    cancel, sleep, barge_in) and the reply as speak/speak_end commands. The
    sidecar owns the audio and answers every transition, including ones the
    pipeline raises itself, with {state, effects, event}.

    This channel opens the real microphone, so it always requires the sidecar
    token (even in dev) and admits one session at a time."""
    global _voice_busy, _session
    await ws.accept()
    if not _TOKEN or ws.query_params.get("token") != _TOKEN:
        await ws.close(code=1008)
        return
    if _voice_busy:
        await ws.close(code=1013)  # try again later: another session owns the mic
        return
    _voice_busy = True

    loop = asyncio.get_running_loop()
    outbox: asyncio.Queue = asyncio.Queue()

    def send(msg: dict) -> None:
        # Pipeline frames can arrive on another thread; hand over safely.
        loop.call_soon_threadsafe(outbox.put_nowait, msg)

    async def sender() -> None:
        while True:
            await ws.send_json(await outbox.get())

    # Opt-in latency trace (P3-08): JARVIS_VOICE_TRACE=<path> appends one JSONL
    # row per event, stamped where the event happens, transcripts redacted.
    trace_path = os.environ.get("JARVIS_VOICE_TRACE")
    trace_file = open(trace_path, "a", encoding="utf-8", buffering=1) if trace_path else None

    def trace(line: str) -> None:
        if trace_file and not trace_file.closed:
            trace_file.write(line + "\n")

    sender_task = None
    stop = None
    try:
        try:
            core, stop = await open_voice_session(send, trace if trace_file else None)
        except Exception as e:  # no device, model download offline, PyAudio error...
            await ws.send_json(_voice_error("idle", "voice_unavailable", str(e), ["play_error"]))
            await ws.close(code=1011)
            return
        sender_task = asyncio.create_task(sender())
        _session = (core, loop)
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
                if not isinstance(msg, dict) or not isinstance(msg.get("type"), str):
                    raise ValueError("expected a JSON object with a string 'type'")
            except ValueError as e:
                send(_voice_error(core.state, "bad_message", str(e)))
                continue
            if msg["type"] in COMMANDS:
                core.on_command(msg)
            else:
                core.on_event(msg)
    except WebSocketDisconnect:
        return
    finally:
        _session = None
        if stop:
            await stop()
        if sender_task:
            sender_task.cancel()  # unsent messages are moot: the shell is gone
        if trace_file:
            trace_file.close()
        _voice_busy = False


def main() -> None:
    import uvicorn

    from .parent_watch import watch_from_env

    watch_from_env()  # exit if the desktop app that started us is gone
    port = int(os.environ.get("JARVIS_SIDECAR_PORT", "0"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
