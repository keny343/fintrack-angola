# Architecture — FinTrack Angola

## Overview

Monorepo with a TypeScript SPA and a TypeScript REST API sharing a PostgreSQL database.

```text
frontend/   Vite + React Router + Recharts
backend/    Express + pg + Zod + Vitest
docs/
docker-compose.yml   Postgres 16
```

## Request flow

1. Browser calls `VITE_API_URL` with `credentials: 'include'`.
2. API authenticates via httpOnly cookie `token` (JWT) or `Authorization: Bearer`.
3. All finance queries are scoped by `user_id`.
4. Mutations write `audit_events` (best-effort).

## Money model

All amounts are **`amount_cents` integers** (1 Kz = 100 centavos). Formatting happens at the edges (`formatAOA`).

## Domain modules

- `backend/src/domain/money.ts` — pure helpers (tested)
- `backend/src/domain/insights.ts` — monthly sentences and the figures behind them
- `backend/src/domain/narration.ts` — prompt and the number check
- `backend/src/domain/chat.ts` — assistant prompt, history window, injection refusal
- `backend/src/domain/notifications.ts` — deterministic notice drafts
- `backend/src/services/ai/` — OpenAI-compatible provider, context, chat turns
- `backend/src/routes/*` — HTTP + authorization
- `backend/src/db/*` — pool, schema, seed

## Swappable SQL executor

`db/pool.ts` lazily creates the `pg` pool and exposes `setQueryExecutor`. Production runs against
Postgres; the integration tests inject PGlite (Postgres in WebAssembly) so the same SQL runs
in-process without Docker. See [`TESTING.md`](./TESTING.md).

## Why PostgreSQL

Differentiates this project from Mara/SIGDoc (MySQL) and supports clean date/`to_char` aggregations for monthly dashboards.
