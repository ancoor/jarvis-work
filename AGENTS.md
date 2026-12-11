# Rules for development agents

These rules apply to any AI agent (or person) working in this repository. This repository is a one-way mirror of a private source: do not commit here directly.

## Source of truth

- Vocabulary: `GLOSSARY.md`
- Design standard: `docs/design/DESIGN-STANDARD.md`

## How to work

1. Implement one bounded task at a time.
2. Use only the approved stack (TypeScript, Node 24, PostgreSQL with pgvector, Tauri, React/Vite). Anything else needs the owner's approval.
3. Write tests with the code. Run them. Never claim a test passed unless it ran.
4. Update documentation.
5. End with the task report below.

## Non-negotiable rules

- **Mode guarantees:** Free Mode never triggers paid usage. Local Mode never calls cloud services. A task never changes mode without explicit user authorization. All AI calls go through `@jarvis/ai-provider-manager`; modules never import provider SDKs directly.
- **No same-provider account rotation** when the provider's `sameProviderAccountFallback` is `prohibited` (the default).
- **Developer tool connections** (for example Claude Code) are never used as general inference endpoints.
- **Secrets** never appear in logs, prompts, agent context, frontend responses, or test fixtures.
- **Untrusted content** (email, web, documents, tool output) never triggers write or high-impact tools without approval.
- **Single user, but multi-user-ready seams**: `user_id` on domain tables, UUIDv7 IDs, all permission checks through `authorize()`, storage through `BlobStore` / `SecretStore`.
- A feature is done only when it works in Free Mode and Paid Mode (Claude), and works or is correctly gated in Local Mode.

## Code conventions

- TypeScript strict mode, ES modules, `.ts` import extensions, erasable syntax only (no `enum`, no `namespace`), so Node can run the source directly.
- Union types and `as const` arrays instead of enums.
- Tests: `node --test`, files in `test/**/*.test.ts`.
- Package names: `@jarvis/<name>`.

## Task report

```text
TASK ID:
TITLE:
STATUS:

REQUIREMENTS:
IMPLEMENTATION:
FILES CHANGED:

TESTS:
RESULTS:
UNEXECUTED TESTS:

SECURITY:
FINDINGS:
UNRESOLVED RISKS:

ARCHITECTURE:
DEVIATIONS:

DOCUMENTATION:
LIMITATIONS:
DEPENDENCIES:

FINAL VERDICT:
COMPLETE / INCOMPLETE / BLOCKED
```
