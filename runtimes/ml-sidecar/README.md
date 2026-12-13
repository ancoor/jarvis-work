# JARVIS ML sidecar (Python)

Local document parsing for the file module (spec Module 16). Phase 3 adds the
voice pipeline here. Runs on `127.0.0.1` only; the backend spawns it with a
loopback port and a shared token, and it needs no network to parse a local file.

## Run (dev)

```bash
cd runtimes/ml-sidecar
uv sync                 # installs FastAPI + MarkItDown (light default)
uv sync --extra full    # also installs Docling for high-fidelity PDF/DOCX
JARVIS_SIDECAR_PORT=8900 JARVIS_SIDECAR_TOKEN=dev uv run python -m jarvis_sidecar.server
```

## Contract

- `GET /health` → `{"ok": true}`
- `POST /parse` (multipart `file`, form `media_type`, `Authorization: Bearer <token>`)
  → `{"text": "...", "pageCount": int|null, "title": str|null}`

This matches the TypeScript `Parser` port; `@jarvis/files` `SidecarParser` is the
client. Engine choice: MarkItDown by default (broad, fast), Docling when
installed for PDF/DOCX layout and tables; plain text is decoded directly.

## Packaging

For distribution the sidecar is frozen (e.g. PyInstaller) and shipped next to
the app, started like the Node API sidecar. Until then it runs from `uv`.
