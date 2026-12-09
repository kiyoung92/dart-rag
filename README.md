# dart-api

Disclosure monitoring for a listed Korean company and its peers, built on [OpenDART](https://opendart.fss.or.kr).
Phase 1: poll OpenDART filings for "our company" and up to 10 peers, classify them, raise in-app and Slack alerts for
major events, and generate LLM summaries whose every bullet is backed by a verified quote from the original filing.

> Status: **M0 scaffold**. The schema, worker handlers and UI land in later milestones. This README is a skeleton
> and will be finalized in M5.

## Architecture (short)

- **Web** — Next.js App Router (`src/app`). Read-only for visitors; a single admin (env credentials) edits the
  workspace. The web process never calls OpenDART, LLMs or Slack; admin actions only enqueue jobs.
- **Worker** — `src/worker/main.ts`. Owns every outbound call (OpenDART, LLM, Slack), the OpenDART key and the call
  ledger. Runs a scheduler tick and a Postgres job queue (`jobs` table, `FOR UPDATE SKIP LOCKED`).
- **Postgres 17** via Docker Compose (`pgvector/pgvector:pg17`). Migrations are plain SQL in `drizzle/`.

The job-queue claim protocol (for any external worker, e.g. a future Python worker) is documented at the top of
`src/core/jobs/queue.ts`; per-queue payload contracts live in `src/core/jobs/queues.ts`.

## Requirements

- Node.js 24 (`.nvmrc`), pnpm 11 (`corepack enable`)
- Docker (for Postgres)

## Setup

```bash
pnpm install
cp .env.example .env            # then edit .env (see below)

docker compose up -d db         # Postgres on 127.0.0.1:${DART_DB_PORT:-54339}
pnpm db:migrate                 # apply migrations to DATABASE_URL
pnpm db:migrate:test            # apply migrations to TEST_DATABASE_URL (integration tests)

pnpm hash-password              # interactive hidden prompt; paste the output into ADMIN_PASSWORD_HASH
```

Use the interactive prompt for `pnpm hash-password`. Do not pass the password via `echo ... |` or a command-line
argument — it would end up in your shell history.

Fill in at least `ADMIN_PASSWORD_HASH`, `SESSION_SECRET` (≥32 chars) and `OPENDART_API_KEY` in `.env`.
Postgres listens on host port **54339** by default (bound to `127.0.0.1`). If that port is taken, set
`DART_DB_PORT` in `.env` and update the port in both `DATABASE_URL` and `TEST_DATABASE_URL`.

The test database `dart_api_test` is created by `docker/initdb/01-create-test-db.sql`, which Postgres runs **only
when the data volume is first initialized**. If you already have a `dart_api_pgdata` volume from before, either
recreate it (`docker compose down -v && docker compose up -d db` — this deletes all local data) or create the
database manually:

```bash
docker compose exec -T db psql -U dart -d dart_api < docker/initdb/01-create-test-db.sql
```

Run the two processes (separate terminals):

```bash
pnpm dev          # web on http://localhost:3000
pnpm dev:worker   # worker (scheduler + job runner)
```

Then: log in as admin → run master sync → seed the demo workspace (available from M1).

## Scripts

| Script                                                        | Purpose                                                      |
| ------------------------------------------------------------- | ------------------------------------------------------------ |
| `pnpm dev` / `pnpm build` / `pnpm start`                      | Next.js web                                                  |
| `pnpm dev:worker` / `pnpm build:worker` / `pnpm start:worker` | Worker (tsx in dev, tsup bundle `dist/worker.js` in prod)    |
| `pnpm db:generate`                                            | Generate SQL migrations from `src/db/schema` into `drizzle/` |
| `pnpm db:migrate` / `pnpm db:migrate:test`                    | Apply migrations to `DATABASE_URL` / `TEST_DATABASE_URL`     |
| `pnpm lint` / `pnpm typecheck` / `pnpm format`                | Static checks                                                |
| `pnpm test` / `pnpm test:integration` / `pnpm test:e2e`       | Unit / integration (real Postgres) / Playwright E2E          |
| `pnpm hash-password`                                          | Create the scrypt hash for `ADMIN_PASSWORD_HASH`             |
| `pnpm spike:*`                                                | OpenDART / LLM spikes (see below)                            |

## Spikes (M0)

The spikes verify OpenDART behaviour the design does not assume (corpCode format, list paging, document ZIP format,
LLM input sizes). They call the **real** OpenDART API with your key, so they need `OPENDART_API_KEY` in `.env`.
Each script exits with a clear message if the key is missing. The key is masked in every console line and output
file. Results go to `spikes-output/` (git-ignored). Calls are capped by `SPIKE_MAX_CALLS` (default 400) and spaced
by `SPIKE_CALL_GAP_MS` (default 300 ms).

Run them in order — each one uses the previous one's output:

```bash
docker compose up -d db && pnpm db:migrate   # optional, lets S1 check pg_trgm on Hangul
pnpm spike:corpcode    # S1: corpCode.xml ZIP — entries, encoding, fields, row count, demo-seed name resolution
pnpm spike:list        # S2: list.json — report_nm/prefixes/rm, 5% reports under issuer, sort stability, name harvest
pnpm spike:document    # S3: document.xml — ZIP entries, encodings, tag inventory, 014 on fresh filings, error format
pnpm spike:llm -- --provider=anthropic   # S5 (optional): input sizes, token counts, Claude request shape
```

Useful options:

- `pnpm spike:list -- --corp=00000000 --days=365 --max-pages=20 --skip-harvest`
- `pnpm spike:document -- --rcept=20240101000001 --limit=10`
- `pnpm spike:llm -- --provider=ollama|openai|anthropic --samples=5 --no-generate`

S5 needs the chosen provider's settings (`ANTHROPIC_API_KEY`, or `OPENAI_API_KEY` + `OPENAI_MODEL`, or a running
Ollama with `OLLAMA_MODEL`). It does not call OpenDART.

## Security notes

- Secrets live only in `.env` (git-ignored). `OPENDART_API_KEY`, LLM keys and the Slack webhook are read only by
  the worker's env schema.
- The logger masks registered secrets, `crtfc_key=` query values, Slack webhook URLs, API-key-shaped strings,
  bearer tokens and connection-string passwords.

## Data source

출처: 금융감독원 전자공시시스템(DART). Check the OpenDART terms of use before deploying publicly.
