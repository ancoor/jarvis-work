"""/voice/pocket/* on the token-authed sidecar server: auth, status shape and the four actions,
with fakes injected (no install, no network). Long jobs live here, not on the voice socket."""
import pytest
from fastapi.testclient import TestClient

from jarvis_sidecar import server
from pocket_fakes import make_manager

TOKEN = "t0k"
AUTH = {"Authorization": f"Bearer {TOKEN}"}


@pytest.fixture
def api(monkeypatch):
    h = make_manager(installed=False)
    monkeypatch.setattr(server, "_TOKEN", TOKEN)
    monkeypatch.setattr(server, "_pocket", h["mgr"])
    with TestClient(server.app) as client:
        yield client, h


ENDPOINTS = [("get", "/voice/pocket/status"), ("post", "/voice/pocket/install"), ("post", "/voice/pocket/download"),
             ("post", "/voice/pocket/cancel"), ("post", "/voice/pocket/remove")]


@pytest.mark.parametrize("method,path", ENDPOINTS)
def test_every_endpoint_rejects_a_missing_or_wrong_token(api, method, path):
    client, _ = api
    body = {"json": {"model": "english", "voice": "eve"}} if path.endswith("download") else {}
    assert getattr(client, method)(path, **body).status_code == 401
    assert getattr(client, method)(path, headers={"Authorization": "Bearer nope"}, **body).status_code == 401


def test_status_has_the_documented_shape(api):
    client, _ = api
    s = client.get("/voice/pocket/status", headers=AUTH).json()
    assert set(s) >= {"state", "installed", "canInstall", "installBlocker", "engine", "model", "voice", "downloadedModel",
                      "partialBytes", "models", "voices", "memory", "task", "diskUsedMb", "credit"}
    assert s["state"] == "not_installed" and s["task"] is None and s["engine"] == "piper" and s["voice"] == "eve"
    assert [m["id"] for m in s["models"]] == ["english", "english_7m_2026-10", "english_2m_2026-10"]
    assert "alba" not in {v["id"] for v in s["voices"]}


def test_install_download_cancel_remove_through_http(api):
    client, h = api
    assert client.post("/voice/pocket/download", headers=AUTH, json={"model": "english", "voice": "eve"}).status_code == 409
    s = client.post("/voice/pocket/install", headers=AUTH).json()
    assert s["state"] == "installed_no_model" and s["task"]["kind"] == "install" and s["task"]["status"] == "done"
    s = client.post("/voice/pocket/download", headers=AUTH, json={"model": "english_2m_2026-10", "voice": "javert"}).json()
    assert s["state"] == "ready" and s["downloadedModel"] == "english_2m_2026-10" and s["task"]["percent"] == 100.0
    assert h["downloaded"] == [("english_2m_2026-10", "javert")]
    r = client.post("/voice/pocket/cancel", headers=AUTH)
    assert r.status_code == 409 and "nothing" in r.json()["detail"].lower()
    s = client.post("/voice/pocket/remove", headers=AUTH).json()
    assert s["state"] == "not_installed" and s["task"]["kind"] == "remove" and s["task"]["freedBytes"] > 0


def test_a_bad_download_body_is_rejected(api):
    client, _ = api
    client.post("/voice/pocket/install", headers=AUTH)
    assert client.post("/voice/pocket/download", headers=AUTH, json={"model": "english"}).status_code == 422
    assert client.post("/voice/pocket/download", headers=AUTH, json={"model": "english", "voice": "alba"}).status_code == 409


def test_the_app_webview_can_call_the_endpoints_but_other_origins_cannot(api):
    """The panel fetches from its own origin with an Authorization header, so the browser sends a preflight first."""
    client, _ = api
    asked = {"Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization"}
    for origin in ("http://tauri.localhost", "tauri://localhost", "http://localhost:5173"):
        r = client.options("/voice/pocket/status", headers={"Origin": origin, **asked})
        assert r.status_code == 200 and r.headers["access-control-allow-origin"] == origin, origin
        assert "authorization" in r.headers["access-control-allow-headers"].lower()
    # A real call from the app origin carries the allow header back, and still needs the token.
    ok = client.get("/voice/pocket/status", headers={**AUTH, "Origin": "http://tauri.localhost"})
    assert ok.status_code == 200 and ok.headers["access-control-allow-origin"] == "http://tauri.localhost"
    assert client.get("/voice/pocket/status", headers={"Origin": "http://tauri.localhost"}).status_code == 401
    # Any other website gets no allow header, so its page cannot read the answer.
    other = client.options("/voice/pocket/status", headers={"Origin": "https://evil.example", **asked})
    assert "access-control-allow-origin" not in other.headers
