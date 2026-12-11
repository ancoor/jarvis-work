# @jarvis/api

The JARVIS backend: a modular monolith over `node:http`, bound to `127.0.0.1`,
authenticated with a per-install bearer token. Runs headless (Part 18 seam 6).

## Configuration (environment)

| Variable | Required | Purpose |
|---|---|---|
| `JARVIS_DATABASE_URL` | yes | Postgres connection string (role subject to RLS) |
| `JARVIS_API_TOKEN` | yes | Bearer token every request must present; the desktop shell generates it |
| `JARVIS_MASTER_KEY_HEX` | desktop | 32-byte master key the shell reads from the OS keychain |
| `JARVIS_MASTER_PASSPHRASE` + `JARVIS_MASTER_SALT_HEX` | headless | Passphrase-derived master key instead |
| `JARVIS_API_PORT` | no | default 4817 |
| `JARVIS_TIME_ZONE` | no | IANA zone for daily/monthly budgets |

## Endpoints (v1)

```
GET    /api/v1/health                              public; { ok, setup }
POST   /api/v1/setup                               create the owner (once)
GET    /api/v1/me
GET    /api/v1/ai/settings
PATCH  /api/v1/ai/settings                         { globalMode, localFallbackInFree, localEscalation, budgetLimits }
GET    /api/v1/providers/catalog
GET    /api/v1/providers/connections               never includes credentials
POST   /api/v1/providers/connections               { providerId, label, connectionType, locality, billing, apiKey?, baseUrl?, priority? }
PATCH  /api/v1/providers/connections/:id           { enabled?, priority?, label?, assignment? }
DELETE /api/v1/providers/connections/:id
POST   /api/v1/providers/connections/:id/validate  health + model discovery + capability probes; body { probe?: none|new|all, maxProbes? }
PUT    /api/v1/providers/connections/:id/models/:modelId/pricing   { inputPerMTok, outputPerMTok, cacheReadPerMTok?, cacheWritePerMTok? }
DELETE /api/v1/providers/connections/:id/models/:modelId/pricing
POST   /api/v1/providers/connections/:id/test      one small generation on this connection
GET    /api/v1/workspaces
POST   /api/v1/workspaces                          { name, type?, localOnly? }
GET    /api/v1/workspaces/:id
GET    /api/v1/workspaces/:id/conversations
POST   /api/v1/conversations                       { workspaceId, title? }
GET    /api/v1/conversations/:id/messages
POST   /api/v1/conversations/:id/messages          { text, attachments? } → SSE
```

SSE events on chat: `routing` · `delta` · `done` · `pause` · `error`.

The first message of a conversation locks its AI mode and eligible
connections (spec 5.9); later global changes apply to new conversations only.

## Run

```bash
pnpm --filter @jarvis/database migrate
JARVIS_DATABASE_URL=... JARVIS_API_TOKEN=$(openssl rand -hex 32) JARVIS_MASTER_PASSPHRASE=dev pnpm --filter @jarvis/api dev
```

## Files (Module 16)

```
POST   /api/v1/workspaces/:wsId/files            { filename, mediaType, dataBase64 } -> { fileId, chunkCount }
GET    /api/v1/workspaces/:wsId/files            list
GET    /api/v1/workspaces/:wsId/files/search?q=  hybrid chunk search
GET    /api/v1/files/:id/content                 { dataBase64 } (preserved original)
DELETE /api/v1/files/:id
```
Active when the local embedding model (see ADR-0012) and parse sidecar
(JARVIS_SIDECAR_URL) are configured; otherwise returns 503.
