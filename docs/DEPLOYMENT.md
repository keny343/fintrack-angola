# Deployment — FinTrack Angola

## Local

1. `cp .env.example .env`
2. `docker compose up -d`
3. `cd backend && npm install && npm run dev`
4. `cd frontend && npm install && npm run dev`

The backend applies `SCHEMA_SQL` and seeds the system categories on boot, so there is no
separate migration step.

### Without Docker (native PostgreSQL)

Create the role and database once, then point `DATABASE_URL` at it:

```bash
psql -U postgres -c "CREATE ROLE fintrack WITH LOGIN PASSWORD 'fintrack_dev';"
psql -U postgres -c "CREATE DATABASE fintrack OWNER fintrack;"
```

Then in `.env`:

```
DATABASE_URL=postgresql://fintrack:fintrack_dev@localhost:5432/fintrack
```

On Windows, `psql` lives in `C:\Program Files\PostgreSQL\<version>\bin`; add it to `PATH` or call
it with the full path.

## Production

| Layer | Where | Config |
|-------|-------|--------|
| Frontend | Vercel, root directory `frontend` | [`frontend/vercel.json`](../frontend/vercel.json) |
| API | Render web service, root directory `backend` | [`render.yaml`](../render.yaml) |
| Database | Neon PostgreSQL (free, no expiry), region AWS Frankfurt | `DATABASE_URL` on Render |

### Why the frontend proxies the API

`frontend/vercel.json` rewrites `/api/*` to the Render service instead of the browser calling
`onrender.com` directly. The session lives in an httpOnly cookie, and a cookie set by another
domain is a third-party cookie: Safari and Firefox block those by default, so login would fail for
a good share of visitors. Proxying keeps the cookie first-party, `SameSite=Lax` stays valid, and
CORS stops being involved at all.

The production build therefore calls the API on its own origin — `VITE_API_URL` is only needed to
point somewhere else. If you do point the browser straight at the API domain, you must also set
`COOKIE_SAMESITE=none` on the API and accept the browser restrictions above.

### Deploying the API (Render)

`render.yaml` is a Blueprint for the web service; it generates `JWT_SECRET` on Render so the secret
never lives in the repo. Open
[dashboard.render.com/blueprint/new](https://dashboard.render.com/blueprint/new?repo=https://github.com/keny343/fintrack-angola),
apply it, then set `DATABASE_URL` and `FRONTEND_URL`.

The database lives on [Neon](https://neon.tech): create a project in AWS Europe (Frankfurt), next to
the API, and copy the **pooled** connection string (it ends in `?sslmode=require`) into
`DATABASE_URL`. The first version used a free Render PostgreSQL, which expires 30 days after creation
and is deleted with its data; that is why the Blueprint no longer declares one.

The schema is applied by the service itself on boot (`SCHEMA_SQL` plus the system categories), both
idempotent, so there is no migration step in the deploy pipeline. New tables for the assistant and
notifications are in that same script; a restart applies them without dropping existing data.

### Assistant on the API (Render dashboard)

Set these on the web service. Do not put the key in Git or in the frontend project.

| Variable | Value |
|----------|--------|
| `AI_API_KEY` | NVIDIA API key |
| `AI_BASE_URL` | `https://integrate.api.nvidia.com/v1` |
| `AI_MODEL` | `openai/gpt-oss-20b` |
| `AI_TIMEOUT_MS` | `60000` |
| `AI_MAX_TOKENS` | `1024` |
| `AI_DAILY_LIMIT` | `40` |

Leave `AI_API_KEY` unset and the dashboard, insights and deterministic narration keep working.
Chat answers 503 until the key is present. The Vercel rewrite already proxies `POST /api/ai/chat`;
no frontend variable is required. If that proxy buffers the body, the reply still arrives whole
after the figure check — the browser never calls NVIDIA itself.

### Deploying the frontend (Vercel)

Import the repository, set the root directory to `frontend`, and keep the detected Vite settings
(`npm run build`, output `dist`). No environment variables are required. If the Render service ends
up on a different hostname than `fintrack-angola-api.onrender.com`, update the rewrite destination
in `frontend/vercel.json`.

### Free plan limits worth knowing

- The free web service sleeps after 15 minutes without traffic; the next request pays roughly a
  minute of cold start, and the Vercel proxy may time it out. Reload once and it answers.
- Neon's free plan suspends the database when idle; the first query after a pause wakes it in about
  a second.
- The filesystem is ephemeral. Nothing in the app writes to disk, so this costs nothing here.

## Demo account

`npm run db:seed-demo` (in `backend/`, with `DATABASE_URL` and `DEMO_PASSWORD` set) creates the
public demo account `adnircio@fintrack.ao`, or resets it if it already exists: three months of
history ending today, a broken food budget, an emergency fund behind pace, and salary, rent and
tuition as recurring rules. It deletes and rewrites only that account.

## Health checks

Probe `GET /health` on the API service — that is the path Render uses.
