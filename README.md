# dart-api

Disclosure monitoring for a watchlist of listed Korean companies, built on [OpenDART](https://opendart.fss.or.kr).
Phase 1: poll OpenDART filings for up to 11 watched companies (관심 회사), classify them, raise in-app and Slack alerts for
major events, and generate LLM summaries whose every bullet is backed by a verified quote from the original filing.

> Status: **Phase 1 complete, pending M6 verification** (M0–M5 done; M6 — status page, admin actions, hardening and
> accessibility — is implemented and awaiting final review). Read "Before exposing publicly" before putting this on
> a network.

## Architecture (short)

```mermaid
flowchart LR
  V[Visitor browser] -->|read-only pages| W[Web: Next.js]
  A[Admin browser] -->|session cookie + X-Requested-With| W
  W -->|SQL: reads, enqueue jobs, audit| DB[(Postgres 17)]
  WK[Worker: scheduler + job runner] -->|claim jobs, write results| DB
  WK -->|filings, documents, corp codes| DART[OpenDART]
  WK -->|summaries, connection tests| LLM[Ollama / Claude / OpenAI]
  WK -->|one message per alert| SL[Slack webhook]
```

Only the worker makes outbound calls. The web process reads Postgres and enqueues jobs (`poll.run`, `master.sync`,
`llm.connection_test`, …); admin actions never call OpenDART, LLMs or Slack directly.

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

docker compose up -d db         # dev flow: Postgres only, on 127.0.0.1:${DART_DB_PORT:-54339}
pnpm db:migrate                 # apply migrations to DATABASE_URL
pnpm db:migrate:test            # apply migrations to TEST_DATABASE_URL (integration tests)

pnpm hash-password              # interactive hidden prompt; paste the output into ADMIN_PASSWORD_HASH
```

This is the development setup. `docker compose up -d db` starts only Postgres; plain `docker compose up` starts the
whole app in containers instead (see [Local deployment (Docker Compose)](#local-deployment-docker-compose)).

Use the interactive prompt for `pnpm hash-password`. Do not pass the password via `echo ... |` or a command-line
argument — it would end up in your shell history.

Choose a randomly generated admin password (a password manager, 16+ characters) or a random passphrase
of 5+ words. With the default `TRUSTED_PROXY_HOPS=0` the login throttle still allows about 9,600
guesses per day from anyone who can reach the login endpoint, so a weak password is not safe.
`pnpm start` binds to `127.0.0.1` only; to serve behind a reverse proxy, run
`pnpm exec next start -H <interface>` and set `TRUSTED_PROXY_HOPS` accordingly.

### Bring your own keys

This repository ships **no keys**. Every credential is yours and lives only in your local `.env` (git-ignored) or,
for LLM keys, in your own local database:

| What                           | Where to get it                                     | Where it goes                                             |
| ------------------------------ | --------------------------------------------------- | --------------------------------------------------------- |
| OpenDART API key (required)    | Sign up at https://opendart.fss.or.kr → 인증키 신청 | `OPENDART_API_KEY`                                        |
| Admin password (required)      | Choose one, then `pnpm hash-password`               | `ADMIN_PASSWORD_HASH`                                     |
| Session secret (required)      | `openssl rand -base64 48`                           | `SESSION_SECRET`                                          |
| Encryption key (for LLM keys)  | `openssl rand -base64 32`                           | `APP_ENCRYPTION_KEY`                                      |
| Slack webhook (optional)       | Your Slack workspace → Incoming Webhooks            | `SLACK_WEBHOOK_URL`                                       |
| Claude / OpenAI key (optional) | Your Anthropic / OpenAI account                     | Settings page (or `ANTHROPIC_API_KEY` / `OPENAI_API_KEY`) |
| Ollama (optional)              | Install Ollama locally and pull a text model        | `OLLAMA_BASE_URL` (default `http://localhost:11434`)      |
| Embedding model (Phase 2)      | `ollama pull bge-m3` (about 1.2 GB)                 | `OLLAMA_EMBED_MODEL` (default `bge-m3`)                   |

Any key-like strings in `tests/` are fake values such as `sk-ant-example-key-…` or
`https://hooks.slack.com/services/EXAMPLE/EXAMPLE/example-webhook-secret`; they do not work against real services.

Fill in at least `ADMIN_PASSWORD_HASH`, `SESSION_SECRET` (≥32 chars) and `OPENDART_API_KEY` in `.env`.
To save LLM API keys from the settings page, also set `APP_ENCRYPTION_KEY` (same value for web and worker):

```bash
openssl rand -base64 32         # paste the output into APP_ENCRYPTION_KEY
```

Back this key up. If it is lost or changed, API keys saved in the UI cannot be decrypted any more and the settings
page asks you to re-enter them (env keys keep working).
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
pnpm dev          # web on http://localhost:3000 (bound to 127.0.0.1 only)
pnpm dev:worker   # worker (scheduler + job runner)
```

`pnpm dev` listens on loopback only. To reach the dev server from another device on your LAN, opt in explicitly with
`pnpm exec next dev -H 0.0.0.0` — this exposes the dev overlay and the login endpoint to the network, so do it only on a
trusted network and only while you need it.

Then, in the browser (or with the API routes below):

1. **Log in** at `/login` with `ADMIN_USERNAME` and the password you hashed (`POST /api/auth/login`).
   Login is throttled to 100 failures per 15 minutes globally and, behind a trusted proxy, 5 failures per 15 minutes
   per client IP (see
   [Login throttling and proxies](#login-throttling-and-proxies)).
2. **Sync the company master** from the settings page (`POST /api/admin/master/sync`). The web process only
   enqueues a `master.sync` job; the running worker downloads `corpCode.xml` (~120k companies) and upserts it.
   Running it again with an unchanged file is a no-op (sha256 skip); companies are never deleted.
3. **Seed the demo workspace** (`POST /api/admin/workspace/seed-demo`): adds 엘앤에프, 에코프로비엠, 포스코퓨처엠,
   코스모신소재, 에코프로 and LG화학 as watched companies (all with 5% large-holding alerts off). It only works on an
   empty workspace. Alternatively search companies (`GET /api/admin/companies/search?q=`) by name or 6-character
   stock code and add them one by one (`POST /api/admin/workspace/companies`). All watched companies are equal; at
   most 11 can be active at a time (checked when adding).

Adding a company enqueues a `backfill.company` job: the worker loads the last `BACKFILL_DAYS` (90) days of filings
for that company with `is_backfill=true` and never raises alerts for them. Only after its backfill is `done` is a
company included in regular polling. Re-adding a company that was watched before (and whose earlier backfill finished
before its last successful fetch) only catches up: the window starts at the last successful fetch minus
`POLL_LOOKBACK_DAYS` instead of the full `BACKFILL_DAYS`.

### What the worker schedules (M2)

The scheduler tick (`WORKER_TICK_SEC`) enqueues, unless a DART halt is active:

- `poll.run` once per polling slot (KST peak `POLL_PEAK_*` every `POLL_PEAK_INTERVAL_MIN`, otherwise
  `POLL_OFFPEAK_INTERVAL_MIN`). Each poll reads `list.json` per active, backfilled company for the last
  `POLL_LOOKBACK_DAYS` days (all pages), stores new filings idempotently, and creates an in-app alert row for
  alert categories (5% large-holding reports only for watched companies whose "대량보유 알림" toggle is on; new
  companies start with it off). With `SLACK_WEBHOOK_URL` set it also queues one Slack message per new alert (see
  "Slack notifications" below). With an active LLM provider it also queues the filing document fetch and one
  summary per new alert (summaries are generated one at a time, capped by `LLM_DAILY_CAP`; alerts created while the
  provider is "none" or before M5 get no summary). Defaults changed in M5: `LLM_TIMEOUT_MS` is now 300000 and
  `ANTHROPIC_SERVER_FALLBACKS` is now false (see `.env.example`).
- `master.sync` when the last successful company-master sync is older than `MASTER_SYNC_INTERVAL_DAYS`.
- `master.market_sync` (market `corp_cls` batch) when its last success is older than `MARKET_SYNC_INTERVAL_DAYS`
  (and right after a `master.sync` that changed data). Phase A reads market-wide `list.json` (`pblntf_ty=A`, last
  ~3 months); phase B calls `company.json` for listed companies whose market is still unknown, at most
  `MARKET_SYNC_MAX_COMPANY_CALLS` per run. It is paused by the daily soft cap (`DART_DAILY_SOFT_CAP`) like
  backfills; regular polling continues.
- Resumes unfinished backfills (after the soft cap resets on the next KST day, or after a halt clears).
- `report.discover` (Phase 2 P2-M1, when `REPORT_DISCOVERY_ENABLED=true`, the default) for each active watched company
  that has never been discovered (including every company already watched at upgrade), was re-added, or got a new
  사업보고서 from polling or backfill since its last discovery. It reads `list.json` with `corp_code`,
  `pblntf_detail_ty=A001` and `last_reprt_at=Y` over the last `REPORT_DISCOVERY_LOOKBACK_DAYS` days (ledger purpose
  `report_discovery`), registers the latest fiscal year's report (and newer amendments of already registered years),
  and queues its `document.fetch` (paragraph limit `REPORT_MAX_PARAGRAPHS`). Discovered reports are stored as hidden
  `filing` rows (`origin='report_discovery'`): they do not appear in the feed and create no alerts, Slack messages or
  summaries; if polling or backfill later lists the same filing it becomes a normal feed row (still no alert). Both
  discovery and report document fetches run at priority -5 in the DART lane (after polling, event documents and
  backfills) and are paused by the daily soft cap and by halts, then resume automatically. Failed discoveries back off
  15 min → 1 h → 6 h → 24 h. `/status` shows the report counts under "사업보고서 색인"; the document counts and ZIP
  total there include report documents.
- `fin.bulk_load` (Phase 3 P3-M1, when `FIN_BULK_ENABLED=true`, the default) once a successful company-master sync
  exists and at least one listed company (`stock_code`) is known. It loads the key accounts (주요계정: assets,
  liabilities, equity, revenue, operating income, net income, …) of every listed company from the multi-company API
  `fnlttMultiAcnt.json`, 100 companies per call (ledger purpose `fin_bulk`), for the 사업보고서 (`11011`) of the
  latest `FIN_BULK_YEARS` fiscal years (default 5; the latest is the previous KST calendar year). Values are stored as
  exact integers in `fin_key_account`; a correction overwrites the value and its `rcept_no`. The latest two years are
  refreshed every `FIN_BULK_REFRESH_DAYS` days (default 7). Cost: about 41 calls per year for ~4,000 listed companies,
  so roughly 205 calls for the first load and about 82 per weekly refresh. The calls count against the shared daily
  soft cap (`DART_DAILY_SOFT_CAP`) and are paused by it and by halts; the job resumes from its saved cursor on the next
  KST day or after the halt clears, without re-calling finished batches. A batch whose response is an HTML page is
  split in half (down to 25 companies) and retried; a batch that still fails is recorded for admins on `/status`, and a
  fiscal year with failed batches (any year in the window, not only the latest two) is re-run in full on the next
  weekly refresh, `FIN_BULK_REFRESH_DAYS` days after its last completion, or right away by the admin refresh button. The job runs at priority -10 in the DART lane and yields to polling. `/status` shows the
  progress per fiscal year under "재무 데이터 적재 (주요계정)".
- `fin.fetch_full` (Phase 3 P3-M3, when `FIN_FULL_ENABLED=true`, the default) for every watched listed company once a
  successful company-master sync exists. It fetches the company's full financial statements (전체 재무제표:
  재무상태표, 손익계산서, 포괄손익계산서, 현금흐름표, 자본변동표) from `fnlttSinglAcntAll.json` (ledger purpose `fin_full`),
  one call per fiscal year and basis (consolidated and separate) for the 사업보고서 (`11011`) of the same
  `FIN_BULK_YEARS` window: at most 10 calls per company on the first fetch (about 110 for a full watchlist of 11).
  The `/compare/statements` view always lists 5 fiscal years, so keep `FIN_BULK_YEARS` at 5 for this feature: with
  fewer years the older ones shown there are never fetched automatically, and with more years the extra stored years
  cannot be viewed.
  Each result is stored as one snapshot row per company, year and basis in `fin_full_statement` (lines as JSON with
  exact integer amounts as strings); the parsed response is archived in `fin_raw_statement`, one version per
  `rcept_no` (a correction adds a version), kept indefinitely and never shown. The latest two years are refreshed every
  `FIN_BULK_REFRESH_DAYS` days, older years are fetched once. A failed year/basis is retried after 15 min → 1 h → 6 h →
  24 h. The calls count against the shared daily soft cap and stop on it and on halts; the sweep re-enqueues the rest
  after they clear. Removing a company from the watchlist stops its refresh but keeps the stored data. The job runs at
  priority -10 in the DART lane and yields to polling. Other listed companies are fetched only by the admin button on
  `/compare/statements`.
- `ownership.refresh` (Phase 4 P4-M1, when `OWNERSHIP_ENABLED=true`, the default) for every actively watched company
  (listed or not). It loads ownership data (ledger purpose `ownership`): the large-holding (5%) reports from
  `majorstock.json` (about the last two years; rows are accumulated, never deleted, and a report replaced by a
  correction is only flagged), the older 5% report list from `list.json` (`D001`, final reports only, since
  2015-01-01, metadata only, at most 10 pages), and from the 사업보고서 (`11011`) of the latest five fiscal years the
  largest-shareholder table (`hyslrSttus.json`, every year L … L−4), its change history (`hyslrChgSttus.json`) and the
  total shares (`stockTotqySttus.json`). First load: 16 calls plus the list pages per company (about 176 + pages for
  11 companies). Afterwards `majorstock` is refreshed every `OWNERSHIP_REFRESH_DAYS` days (default 7), and right away
  when polling stores a new large-holding filing (majorstock) or a new 사업보고서 (latest-year items); other items are
  fetched once. Share counts are exact integers and percentages exact decimals. `013` is stored as "no data" and never
  overwrites stored data; a failed item keeps its data and is retried after 15 min → 1 h → 6 h → 24 h. The calls count
  against the shared daily soft cap and stop on it and on halts (recorded as "보류" on `/status`); the sweep re-enqueues
  only the unfinished items after they clear. Removing a company from the watchlist stops its refresh but keeps the
  stored data. The job runs at priority -10 in the DART lane, yields to polling, and never creates alerts or Slack
  deliveries. `/status` shows the progress per source under "지분 데이터 적재".
- Ownership pages (Phase 4 P4-M2, public, read-only, DB only): `/ownership` lists the watched companies in watchlist
  order (latest reported largest-shareholder group rate, base date, 5% reports in the last 365 days, latest 5% report
  date; former watched companies with data are listed separately under "이전 관심 회사"), and `/ownership/{corpCode}`
  shows the largest-shareholder tables, the 5% report timeline and the share-count history of one company, each value
  as reported with a link to its source filing. The group rate is only the reported total row (it is never summed from
  holder rows; "—" with a visible reason when there is none), and the rates of different sources are labelled
  separately and never combined. An invalid or unknown company code, or an unwatched company with no data, shows an inline message with HTTP 200.
  Admins see a "지금 갱신" button on the detail page of an actively watched company. Visitors never trigger OpenDART
  calls or jobs. P4-M3 adds a trend chart of the reported year-end group rate (SVG, no client JS, one series, gaps
  with a reason) next to the per-year table, a "CSV 내려받기" link (`GET /api/ownership/export`), and a "지분 현황"
  link on alert rows and filing detail pages for companies whose ownership page has data or is actively watched.

Annual-report indexing (Phase 2 P2-M2, when `REPORT_INDEX_ENABLED=true`, the default) runs regardless of DART halts and
of `LLM_PROVIDER` (embeddings always use local Ollama `OLLAMA_EMBED_MODEL` at `OLLAMA_BASE_URL`):

- When a current report's document is stored, a `report.index` job is queued in the same transaction. It splits the
  report into paragraph-aligned chunks (about 1,000 characters each, at most 2,000; one file per chunk; a paragraph
  longer than 2,000 characters is split at sentence boundaries so no input exceeds bge-m3's effective 2,048-token
  per-input limit under Ollama defaults) and embeds them 16 at a time
  through `POST /api/embed` (`keep_alive` 5 minutes, so the model unloads after the work). Each run embeds at most 64
  chunks and then yields the `llm` lane, so summaries (priority 10) run before the next unit (indexing is priority
  0). A large report takes about 2–2.3 minutes of GPU time in total. Embedding calls are not counted in
  `LLM_DAILY_CAP` or "오늘 요약 LLM 호출".
- Every tick a sweep re-queues current reports that are waiting without a job (for example right after the upgrade),
  marks reports left `indexing` without a job, or left waiting after their last index job died, as failed
  (`index_interrupted`), and re-queues ready reports whose embedding model differs from `OLLAMA_EMBED_MODEL` (they are
  re-embedded in place) or whose chunker version is older (their chunks are rebuilt).
- Failures are recorded with a fixed code (Ollama unreachable, model not pulled, invalid response, no text,
  interrupted). Connection errors and timeouts are tried up to 3 times in total (retries after 1, then 2 minutes).
  Admins see failed reports on `/status` and can retry them with "재색인".
- `/status` shows the number of queryable chunks and, while indexing, the progress in chunks to everyone.

Annual-report Q&A (Phase 2 P2-M3 backend, P2-M4 pages):

- Pages: `/qa` lists all questions, newest first, 20 per page (`?page=N`), and `/qa/{questionId}` shows one question
  with its answer, the "AI 생성 답변" label, provider, model, generation time (KST) and "인용 n 원문 보기" links that
  open the source viewer at the quoted paragraph. Everyone can read them (the nav item is "사업보고서 Q&A"). Only
  admins see the ask form above the list (report selector, question box with a 500-character counter, and the reason
  whenever asking is not possible), a delete button on each row (except while generating), and the diagnostic
  details on the question page. While a question is pending, both pages refresh themselves every 5 seconds until it
  finishes.

- An admin asks a question about one current, indexed (`ready`) report with `POST /api/admin/qa/questions`. Only one
  question can be pending (queued or generating) at a time across the whole app. The question, a `qa.answer` job and
  an audit row are written in one transaction; the web app never calls a model.
- The worker runs `qa.answer` on the `llm` lane at priority 20 (before summaries and index units). It embeds the
  question once with `OLLAMA_EMBED_MODEL`, retrieves up to 12 excerpts (about 12,000 characters) from that report only
  (vector top 50 + substring keyword top 50, fused with RRF), and makes at most one call to the active text provider
  (same provider, model, `LLM_*` and `OLLAMA_NUM_CTX` settings as summaries). There is no automatic retry. Answers
  are 1–5 statements, each backed by verbatim quotes that are checked against the report paragraphs; a statement
  whose numbers do not all appear in its quotes is flagged (years, months and days backed by the question, a date in
  the quotes, or the report's period end are accepted). No supporting quote gives "근거를 찾지 못함".
- Q&A calls are capped by `QA_DAILY_CAP` per KST day (default 50), counted separately from `LLM_DAILY_CAP`. From
  P2-M3 on, `/status` shows them as separate cards: "오늘 요약 LLM 호출" (summary calls only) and "오늘 Q&A 호출".
- Every tick a Q&A sweep marks questions left `generating` or `queued` without a job as failed (`lease_expired`),
  together with their pending LLM call. It runs regardless of DART halts.
- Retrieval and answer quality are measured locally with `pnpm eval:qa` (see "Annual-report Q&A evaluation" below
  and the P2-M5 write-up under `docs/research/`).

Expired `rate_limited` / `maintenance` halts are cleared by the tick; a `config_error` halt stays until the key is
fixed.

### Slack notifications (M4)

Set `SLACK_WEBHOOK_URL` (an https Slack Incoming Webhook; worker only, never read by the web process) and restart
the worker. Without it Slack is off: new alerts still appear in the app, and their Slack delivery is recorded as
skipped.

- **One message per alert**, sent individually (no digest), including bursts after downtime. The worker spaces
  messages at least 1.1 s apart to stay under Slack's webhook rate limit. A message has the company name, category,
  an "[정정]" marker for amendments, the report title, the receipt date, a DART link and a link to the filing's page
  in this app. That link is built from `APP_BASE_URL` (default `http://localhost:3000`, so it only opens locally
  unless you set it to your real address). LLM summaries are never sent.
- **At most once.** A message is never sent twice. Definite failures (HTTP 408/429/5xx, or a connection that failed
  before the request was sent) are retried with backoff, at most `SLACK_MAX_RETRIES` times (default 3, so up to 4
  POSTs); other 4xx responses (for example a revoked webhook) fail without retrying. If the outcome is unknown
  (timeout or connection reset after the request was sent, or the worker stopped mid-send), the delivery is marked
  as unknown and is **never resent**, because it may have arrived.
- **Only alerts created after you upgrade to M4 are sent.** Alerts created earlier are not sent to Slack, and
  backfilled filings never alert.
- The status page shows whether Slack is enabled, delivery counts, and the latest unknown/failed deliveries (with a
  short reason such as an HTTP status), so you can check them by hand. The webhook URL is never logged or stored.
- No migration is needed for M4. Rolling back is a plain code revert.

### LLM settings (M3)

The settings page has an **LLM 설정** section (admin only; visitors see only the active provider and model):

- **Active provider**: 사용 안 함 / Ollama / Claude / OpenAI. Once saved, the DB value overrides `LLM_PROVIDER`;
  without a saved value the env value is used (shown as ".env"). `mock` cannot be selected.
- **Model per provider**: saved in the DB, empty = env value (`OLLAMA_MODEL`, `ANTHROPIC_MODEL` default
  `claude-opus-5-5`, `OPENAI_MODEL`). The Ollama model must be picked from the list refreshed by the worker
  ("모델 목록 새로고침"); only models whose Ollama capabilities include `completion` are listed (embedding-only
  models such as `bge-m3` are excluded). The Ollama address is `OLLAMA_BASE_URL` in `.env` only.
- **API keys (Claude / OpenAI)**: encrypted with `APP_ENCRYPTION_KEY` (AES-256-GCM) by the web process and stored
  as ciphertext plus the last 4 characters; only the worker decrypts. A saved key wins over the env key.
- **연결 테스트**: the worker makes one minimal generation call (Ollama 60 s timeout, cloud 30 s) and stores the
  result (ok / fixed error code, latency, model, key source). Tests and refreshes are not counted in
  `LLM_DAILY_CAP` or "오늘 요약 LLM 호출". Changing a model or key clears the previous test result.

Refresh and test run as `llm.models_refresh` / `llm.connection_test` jobs on the worker's side lane, so the
worker must be running.

### Admin API

All admin routes require the admin session cookie (401 otherwise) and a same-origin request (403 for
cross-origin `Origin` / `Sec-Fetch-Site`). Every non-GET/HEAD request to the admin routes and to
`/api/auth/login` / `/api/auth/logout` must also send the header `X-Requested-With: fetch` (403 otherwise) — the
web UI does this automatically; with curl add `-H 'X-Requested-With: fetch'`. Errors are
`{"error":{"code","message"}}` with Korean messages.

Public route: `GET /api/health` is a liveness check for the container healthcheck. It needs no session, reads no
database or configuration, and always returns 200 `{"status":"ok"}` with `Cache-Control: no-store`.

Public route: `GET /api/compare/companies/search` (the `/compare` company picker) needs no session, only a
same-origin request, and returns only companies with loaded key-account data.

Public route: `GET /api/compare/export?a=&b=&basis=` (the "CSV 내려받기" link on `/compare`) needs no session, only a
same-origin request, and downloads the comparison table as CSV (UTF-8 with BOM, CRLF, one value per line). Amounts
are exact whole numbers in the reporting currency whatever unit the screen shows; ratios and growth rates use the
screen's one decimal. Text cells starting with `=`, `+`, `-`, `@`, tab or CR get a leading `'`. The file name is
ASCII only (`compare-{a}-{b}-{basis}.csv`). `unit` and `metric` are ignored. It only reads the database. The
`/compare` page also draws a trend chart (SVG, no client JS) for the metric chosen with the `metric` URL parameter
(default `revenue`).

Public route: `GET /api/ownership/export?corpCode=` (the "CSV 내려받기" link on `/ownership/{corpCode}`) needs no
session, only a same-origin request, and downloads that company's ownership data as CSV (UTF-8 with BOM, CRLF, one
value per line, 13 columns). Share counts are exact integers and rates the exact reported decimals (no `%`); a missing
value is an empty cell, never 0. The source column is the DART viewer URL. Text cells starting with `=`, `+`, `-`, `@`,
tab or CR get a leading `'`. The file name is ASCII only (`ownership-{corpCode}-{YYYYMMDD}.csv`, KST date). It only
reads the database.

Admin-only data: the status page hides diagnostics (error details, Slack delivery issues, admin actions) from
visitors; the server strips them before rendering, so they are not in the HTML or RSC payload either.

Request caps (see [Request limits](#request-limits)): every non-GET/HEAD admin request also counts against one global
budget (`ADMIN_MUTATION_RATE_LIMIT_PER_MIN`, default 60 per 60 s window) and returns 429 `rate_limited` with a
`Retry-After` header (seconds) when it is used up. Order of checks: 401 → 403 → 429 (then route-specific errors such
as 423 / 409). GET routes are not limited.

| Method & path                                                           | Success                                 | Errors                                                                                                 |
| ----------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `POST /api/auth/login`                                                  | 204 + cookie                            | 400 `invalid_input`, 401 `invalid_credentials`, 429 `too_many_attempts`, 503                           |
| `POST /api/auth/logout`                                                 | 204                                     | –                                                                                                      |
| `GET /api/auth/session`                                                 | 200 `{authenticated}`                   | –                                                                                                      |
| `GET /api/health` (public, no session)                                  | 200 `{status: "ok"}`                    | –                                                                                                      |
| `GET /api/admin/companies/search?q=&limit=`                             | 200 `{items}`                           | 400, 401, 403                                                                                          |
| `GET /api/compare/companies/search?q=&limit=` (public, no session)      | 200 `{items}` (companies with data)     | 400 `invalid_input`, 403 (cross-site)                                                                  |
| `GET /api/compare/export?a=&b=&basis=` (public, no session)             | 200 CSV file (`text/csv`, UTF-8 BOM)    | 400 `invalid_input` (code format, same company, no table), 403 (cross-site)                            |
| `GET /api/ownership/export?corpCode=` (public, no session)              | 200 CSV file (`text/csv`, UTF-8 BOM)    | 400 `invalid_input` (code format), 404 `not_found` (no exportable data), 403 (cross-site)              |
| `POST /api/admin/workspace/companies`                                   | 201 workspace                           | 404 `corp_not_found`, 409 `already_watched` / `watchlist_limit_reached` / `conflict`                   |
| `DELETE /api/admin/workspace/companies/{corpCode}`                      | 200 workspace                           | 400, 404 `not_watched`                                                                                 |
| `PATCH /api/admin/workspace/companies/{corpCode}` `{largeHoldingAlert}` | 200 workspace (idempotent)              | 400, 404 `not_watched`                                                                                 |
| `POST /api/admin/workspace/seed-demo`                                   | 200 `{workspace, resolved, unresolved}` | 409 `workspace_not_empty`, 412 `master_empty`                                                          |
| `POST /api/admin/master/sync`                                           | 202 `{jobId}`                           | 409 `already_running`                                                                                  |
| `POST /api/admin/master/market-sync`                                    | 202 `{jobId}`                           | 409 `already_running`                                                                                  |
| `POST /api/admin/financials/refresh`                                    | 202 `{jobId}`                           | 412 `master_empty`, 409 `already_running`, 429                                                         |
| `POST /api/admin/financials/full-statements` `{corpCode}`               | 202 `{jobId}`                           | 400 `invalid_input`, 404 `corp_not_found`, 409 `already_running`, 429                                  |
| `POST /api/admin/ownership/refresh` `{corpCode}`                        | 202 `{jobId}`                           | 400 `invalid_input`, 404 `not_watched`, 409 `already_running`, 429                                     |
| `GET /api/admin/llm/settings`                                           | 200 LLM settings                        | 401, 403                                                                                               |
| `PUT /api/admin/llm/settings`                                           | 200 LLM settings                        | 400 `invalid_input` (incl. `mock`)                                                                     |
| `PUT /api/admin/llm/providers/{provider}`                               | 200 LLM settings                        | 400, 404 `not_found`, 409 `model_not_available`                                                        |
| `PUT /api/admin/llm/providers/{p}/api-key`                              | 200 LLM settings (last 4 chars only)    | 400 (incl. `ollama`), 404, 412 `encryption_not_configured`                                             |
| `DELETE /api/admin/llm/providers/{p}/api-key`                           | 200 LLM settings                        | 400 (`ollama`), 404                                                                                    |
| `POST /api/admin/llm/providers/{p}/test`                                | 202 `{jobId}`                           | 404, 409 `already_running`, 429 `rate_limited` (per provider)                                          |
| `POST /api/admin/llm/models/refresh`                                    | 202 `{jobId}`                           | 409 `already_running`                                                                                  |
| `GET /api/admin/alerts/unread-count`                                    | 200 `{count}`                           | 401, 403                                                                                               |
| `POST /api/admin/alerts/read-all` (optional `{upToId}`)                 | 200 `{updated}`                         | 400 `invalid_input`, 401, 403, 429                                                                     |
| `POST /api/admin/alerts/{id}/read`                                      | 204 (idempotent)                        | 400 `invalid_input`, 404 `not_found`, 429                                                              |
| `POST /api/admin/poll/run-now`                                          | 202 `{jobId}`                           | 423 `dart_halted`, 409 `already_running`, 429                                                          |
| `POST /api/admin/system/clear-halt`                                     | 204 (idempotent)                        | 409 `not_config_error`, 429                                                                            |
| `POST /api/admin/reports/{reportId}/reindex`                            | 202 `{jobId}`                           | 400 `invalid_input`, 404 `not_found`, 409 `already_indexing` / `not_retryable`, 429                    |
| `POST /api/admin/qa/questions` `{reportId, question}`                   | 202 `{questionId}`                      | 400 `invalid_input`, 404 `not_found`, 409 `report_not_ready` / `llm_disabled` / `already_pending`, 429 |
| `DELETE /api/admin/qa/questions/{questionId}`                           | 204                                     | 400 `invalid_input`, 404 `not_found`, 409 `question_pending`, 429                                      |

DTO types live in `src/server/contracts.ts`.

The former routes `PUT /api/admin/workspace/our-company`, `POST /api/admin/workspace/peers` and
`DELETE /api/admin/workspace/peers/{corpCode}` were removed with the watchlist model (they now return 404), and the
feed no longer accepts a `role` query parameter (old `?role=` links redirect to the canonical feed URL).

### Operations runbook (M6)

The admin-only **관리 작업** section of `/status` offers the two actions below; both enqueue work for the worker
(the web process makes no outbound call) and are recorded in `admin_audit_log`.

- **Run a poll now** (`POST /api/admin/poll/run-now`): enqueues one `poll.run` job. 409 if a poll is already queued or
  running, 423 while an OpenDART halt is active. A manual run does not consume the next scheduled polling slot.
  The worker must be running.
- **Halts** (the OpenDART call stop, `system_state.dart_halt`):
  - `rate_limited` / `maintenance`: cleared automatically by the scheduler tick when they expire. Nothing to do.
  - `config_error` (invalid or missing OpenDART key): fix `OPENDART_API_KEY`, restart the worker (a key change clears
    it on start), or click "중단 해제" (`POST /api/admin/system/clear-halt`). It makes no external call; the worker
    re-checks the key on its next call and halts again if it is still wrong. With no halt, or a non-`config_error`
    halt, the API answers 204 (no halt) or 409 `not_config_error`.
- **Stale-poll banner** (`poll_stale`): shown when the last successful poll is older than two polling intervals plus a
  grace period. Check that the worker is running, the halt state, and the latest poll errors on `/status`.
- **Refresh financial data now** ("재무 데이터 지금 갱신", `POST /api/admin/financials/refresh`): enqueues one
  `fin.bulk_load` job that refreshes the latest two fiscal years at once (plus any unfinished or missing year). 412 if no
  listed company is known yet (sync the company master first), 409 if a load is already queued or running. It is not
  recorded in `admin_audit_log` and does not check halts (the job records a halt or the soft cap as "일시 중단" and
  resumes later). Each run costs about 41 OpenDART calls per year it loads, from the shared daily soft cap.
- **Load full financial statements** ("전체 재무제표 불러오기", `POST /api/admin/financials/full-statements`
  `{corpCode}`): shown to admins on `/compare/statements` for each selected company. Enqueues one `fin.fetch_full` job
  that re-fetches that company's whole window (at most 10 OpenDART calls). Works for any listed company, watched or
  not. 404 if the company is not a listed company in the master, 409 if a fetch for that company is already queued or
  running. Not recorded in `admin_audit_log` and does not check halts.
- **Refresh ownership data** (`POST /api/admin/ownership/refresh` `{corpCode}`): the "지금 갱신" button on `/ownership/{corpCode}` (admins, actively watched companies only) enqueues one
  `ownership.refresh` job that re-fetches all ownership items of that watched company (14 OpenDART calls plus the
  `D001` list pages). 404 `not_watched` if the company is not actively watched (including companies removed from the
  watchlist), 409 if a refresh for that company is already queued or running. Not recorded in `admin_audit_log` and
  does not check halts (the job records a halt or the soft cap as "보류" and resumes later).
- **Login lockout**: `pnpm auth:clear-throttle` (see [Login throttling and proxies](#login-throttling-and-proxies)).
- **Request-limit lockout**: `DELETE FROM rate_limit_bucket;` (see [Request limits](#request-limits)).

### Before exposing publicly

The default setup is local-first and single-admin. Visitor pages are read-only, but before reaching them over a
network, check each item:

- [ ] **Rate-limit public pages yourself.** Only admin mutations and login are rate limited by the app. Public pages
      (`/`, `/status`, filing pages, the source viewer) have no application-level limit, so put a rate limit or WAF
      in your reverse proxy.
- [ ] **Protect the login.** Add an IP allowlist and/or MFA in front of `/login` (ADR-023); the app has a single
      password and a global throttle only.
- [ ] **Set `TRUSTED_PROXY_HOPS`** to the exact number of trusted proxies, and make the app reachable only through
      them (see [Login throttling and proxies](#login-throttling-and-proxies)). Serve over https and set
      `APP_BASE_URL` to the https address (secure cookies, HSTS, Slack links).
- [ ] **Separate keys**: use different values for `SESSION_SECRET` and `APP_ENCRYPTION_KEY`, keep both out of the
      repository, and back up `APP_ENCRYPTION_KEY` (ADR-032).
- [ ] **Database**: keep Postgres bound to loopback or a private network; back up outside the repository.
- [ ] **Source viewer limits**: long filings are shown as a window around the cited paragraph with a notice and a link
      to the original on DART; the response stays under a fixed size budget. Do not raise those caps without
      re-measuring.
- [ ] **Terms of use**: check the OpenDART terms (see "Data source").

### Upgrading to the watchlist model (migration `0004_watchlist`)

Migration `0004` replaces "our company + peers" with a single watchlist: it adds
`workspace_member.large_holding_alert` (former "our company" rows → on, peers → off), then drops the old role
columns from `workspace_member` and `alert`. All member history and alerts are kept. Old and new code do
not work against each other's schema, so upgrade in this order:

1. Stop the web app and the worker.
2. Back up the database **outside the repository**:
   `docker compose exec -T db pg_dump -U dart -d dart_api > "$HOME/dart-api-backup-before-0004.sql"` and
   `chmod 600 "$HOME/dart-api-backup-before-0004.sql"`. Dumps contain your data (and encrypted LLM keys); keep them
   private and never commit them.
3. `pnpm db:migrate`
4. Start the new build (web and worker).

The migration is forward-only; to roll back, restore the backup and check out the previous commit.

### Upgrading to migration `0005_audit_rate_limit`

Migration `0005` only adds two new, empty tables: `admin_audit_log` (records real changes of the 5% large-holding
alert setting) and `rate_limit_bucket` (the request caps below). Old code ignores both tables, but the new code
**requires** `rate_limit_bucket`: without it every admin mutation fails with 500 (the limiter fails closed). So
migrate **before** starting the new code:

1. Stop the web app and the worker.
2. Back up the database outside the repository (as above, e.g. `"$HOME/dart-api-backup-before-0005.sql"`,
   `chmod 600`).
3. `pnpm db:migrate`
4. Start the new build (web and worker).

### Upgrading to migration `0006_m6_indexes`

Migration `0006` changes indexes only (no columns, constraints or data): it adds `jobs_dedupe_key_terminal_idx` and
`alert_created_id_idx` and replaces `alert_created_idx`. Old and new code both work with either schema. The indexes
are built with a plain `CREATE INDEX` inside the migration transaction (not `CONCURRENTLY`), which blocks writes to
`jobs` and `alert` for a moment (about 2 s measured at 1M jobs), so stop the processes first:

1. Stop the web app and the worker.
2. Back up the database outside the repository (e.g. `"$HOME/dart-api-backup-before-0006.sql"`, `chmod 600`).
3. `pnpm db:migrate` (applies `0006`)
4. Start the new build (web and worker).

To roll back, restore the backup and check out the previous commit. A lossless manual SQL is in `docs/DATA_MODEL.md`.

### Upgrading to migration `0007_p2_reports`

Migration `0007` (Phase 2 P2-M1) creates the `vector` extension (no vector columns yet), adds the tables `report` and
`report_discovery_state`, and adds `filing.origin` (`'list'` for every existing row; a metadata-only change plus one
short check scan of `filing`). Old code works on the new schema, but the new code **requires** it, so migrate first:

1. Stop the web app and the worker.
2. Back up the database outside the repository (e.g. `"$HOME/dart-api-backup-before-0007.sql"`, `chmod 600`).
3. `CREATE EXTENSION vector` needs a superuser (pgvector is not a trusted extension). The local Docker role `dart`
   is a superuser, so nothing extra is needed there. If your app role is **not** a superuser, have a superuser run
   `CREATE EXTENSION IF NOT EXISTS vector;` in the app database first; the migration's `IF NOT EXISTS` then passes.
   On managed Postgres, pgvector must be installed or allow-listed. If the extension cannot be created, the whole
   migration batch rolls back and the database stays at `0006`.
4. `pnpm db:migrate` (applies `0007`)
5. Start the new build (web and worker).

After the first start every active watched company is due for discovery at once: about one `list.json` and one
`document.xml` call per company, run one at a time behind polling. Each report adds roughly 10–15 MB to the database
(ZIP about 0.8 MB plus about 1M characters of extracted paragraphs; superseded versions are kept for citations). Set
`REPORT_DISCOVERY_ENABLED=false` to postpone this.

To roll back, restore the backup and check out the previous commit. A tested manual SQL is in `docs/DATA_MODEL.md`;
it is lossy (discovered hidden filings, report documents and discovery state are deleted, and can be rebuilt by
rediscovery after migrating forward again). If `0012`, `0011`, `0010`, `0009` or `0008` is applied, run those rollbacks first (order
0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004).

### Upgrading to migration `0008_p2_chunks`

Migration `0008` (Phase 2 P2-M2) adds the table `report_chunk` (one row per chunk with a `vector(1024)` embedding and
a trigram index on the chunk text; no HNSW/IVFFlat index) and four nullable index columns plus two checks on
`report` (a metadata-only change and one short check scan of the small `report` table). Old code works on the new
schema, but the new code **requires** it, so migrate first:

1. Stop the web app and the worker.
2. Back up the database outside the repository (e.g. `"$HOME/dart-api-backup-before-0008.sql"`, `chmod 600`).
3. Pull the embedding model on the machine that runs Ollama: `ollama pull bge-m3` (about 1.2 GB). Without it every
   report fails with "임베딩 모델이 설치되지 않음" after one call; pull the model and use "재색인" on `/status`.
4. `pnpm db:migrate` (applies `0008`)
5. Start the new build (web and worker).

After the first start the worker indexes every current report that is waiting (`queued`), one at a time: about
2–2.3 minutes of GPU time per large report, roughly 25 minutes for 11 companies. Summaries still go first between
64-chunk units. Set `REPORT_INDEX_ENABLED=false` to postpone this (jobs wait unclaimed and reports stay "색인
대기"). Each indexed report adds about 7–10 MB (chunks and vectors); superseded ready reports keep their chunks.
Changing `OLLAMA_EMBED_MODEL` later re-embeds every current report (the comparison is verbatim, so `bge-m3` and
`bge-m3:latest` differ); reports are not queryable while they are re-embedded. Summary jobs that were already queued
before the upgrade keep priority 0 until they run; new ones use 10.

To roll back, restore the backup and check out the previous commit. A tested manual SQL is in `docs/DATA_MODEL.md`;
it is lossy (chunks and embeddings are deleted and indexed or index-failed reports return to "색인 대기"; everything
is rebuilt by indexing again after migrating forward). Run it right after the `0012`, `0011`, `0010` and `0009` rollbacks
(if applied) and before any older rollback (order 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004).

### Upgrading to migration `0009_p2_qa`

Migration `0009` (Phase 2 P2-M3) adds the tables `qa_question` (one row per question, with a partial unique index that
allows only one pending question) and `qa_answer` (one row per answer statement). It is purely additive: no existing
table changes and nothing is backfilled. Old code works on the new schema, but the new code **requires** it, so
migrate first:

1. Stop the web app and the worker.
2. Back up the database outside the repository (e.g. `"$HOME/dart-api-backup-before-0009.sql"`, `chmod 600`).
3. `pnpm db:migrate` (applies `0009`)
4. Optionally set `QA_DAILY_CAP` in `.env` (default 50).
5. Start the new build (web and worker).

No new model is needed: Q&A uses the text model you already use for summaries and the `bge-m3` embedding model from
P2-M2. Only current reports that finished indexing can be asked about.

To roll back, restore the backup and check out the previous commit. A tested manual SQL is in `docs/DATA_MODEL.md`;
it is lossy (questions and answers are deleted; Q&A `llm_call` ledger rows and audit rows are kept). Run it right
after the `0012`, `0011` and `0010` rollbacks (if applied) and before every other rollback (order 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 →
0005 → 0004).

### Upgrading to migration `0010_p2_drop_chunk_trgm`

Migration `0010` changes indexes only (no columns, constraints or data): it drops the unused trigram index
`report_chunk_body_trgm_idx` on the chunk text. Q&A keyword search has not used it since P2-M5. The `pg_trgm`
extension and the company-name index `corp_name_trgm_idx` stay. Old and new code both work with either schema. The
drop runs inside the migration transaction (not `CONCURRENTLY`) and locks `report_chunk` for a few milliseconds, so
stop the processes first:

1. Stop the web app and the worker.
2. Back up the database outside the repository (e.g. `"$HOME/dart-api-backup-before-0010.sql"`, `chmod 600`).
3. `pnpm db:migrate` (applies `0010`)
4. Start the new build (web and worker).

To roll back, restore the backup and check out the previous commit. A tested manual SQL is in `docs/DATA_MODEL.md`;
it is lossless. It rebuilds the index in one build over the whole `report_chunk` table (current and superseded
reports), which blocks writes to `report_chunk` until the build finishes (seconds per indexed report, so longer with
many reports); reads continue. Stop the web app and the worker while rolling back. Run it right after the `0012` and `0011` rollbacks (if applied) and before every other rollback (order 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004).

### Upgrading to migration `0011_p3_fin_key_account`

Migration `0011` (Phase 3 P3-M1) adds two tables: `fin_key_account` (key-account values, one row per company, fiscal
year, report, consolidated/separate basis and account) and `fin_load_period` (load state and resume cursor per fiscal
year). It is purely additive: no existing table changes, no locks on existing tables, no backfill. Old code works on the
new schema (it ignores the tables; a leftover `fin.bulk_load` job is not claimed), but the new code **requires** it,
so migrate first:

1. Stop the web app and the worker.
2. Back up the database outside the repository (e.g. `"$HOME/dart-api-backup-before-0011.sql"`, `chmod 600`).
3. `pnpm db:migrate` (applies `0011`)
4. Optionally set `FIN_BULK_ENABLED`, `FIN_BULK_YEARS` and `FIN_BULK_REFRESH_DAYS` in `.env` (see `.env.example`).
5. Start the new build (web and worker).

After the first start the worker loads five fiscal years of key accounts for every listed company: about 205
OpenDART calls in a few minutes, counted against the daily soft cap. The tables grow to about 85 MB for five years
(about 17 MB per added year). Set `FIN_BULK_ENABLED=false` to postpone this (the admin button still works).

To roll back, restore the backup and check out the previous commit. A manual SQL is in `docs/DATA_MODEL.md`; it is
lossy (the loaded values and load state are deleted and are rebuilt by loading again after migrating forward;
`fin_bulk` ledger rows are kept). Run it right after the `0012` rollback (if applied) and before every other rollback (order 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 →
0005 → 0004).

### Upgrading to migration `0012_p3_fin_full_statement`

Migration `0012` (Phase 3 P3-M3) adds two tables: `fin_full_statement` (one full-statement snapshot per company, fiscal
year, report and basis, with status and the lines as JSON) and `fin_raw_statement` (the parsed OpenDART response, one
version per `rcept_no`). It is purely additive: no existing table changes, no locks on existing tables, no backfill.
Old code works on the new schema (it ignores the tables; a leftover `fin.fetch_full` job is not claimed), but the new
code **requires** it, so migrate first:

1. Stop the web app and the worker.
2. Back up the database outside the repository (e.g. `"$HOME/dart-api-backup-before-0012.sql"`, `chmod 600`).
3. `pnpm db:migrate` (applies `0012`)
4. Optionally set `FIN_FULL_ENABLED` in `.env` (see `.env.example`).
5. Start the new build (web and worker).

After the first start the worker fetches the full statements of every watched listed company: at most 10 OpenDART
calls per company (about 110 for 11 companies), counted against the daily soft cap. Each call stores about 60–120 KB
of raw JSON (compressed by PostgreSQL). Set `FIN_FULL_ENABLED=false` to postpone this (the admin button still works).

To roll back, restore the backup and check out the previous commit. A manual SQL is in `docs/DATA_MODEL.md`; it is
lossy (the fetched statements and raw responses are deleted and are fetched again after migrating forward; `fin_full`
ledger rows are kept). Run it right after the `0013` rollback (if applied) and before every other rollback (order
0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 → 0004).

### Upgrading to migration `0013_p4_ownership`

Migration `0013` (Phase 4 P4-M1) adds seven tables for ownership data: `own_source_state`, `own_major_holding`,
`own_filing_meta`, `own_period_report`, `own_holder`, `own_holder_change` and `own_share_total`. It is purely
additive: no existing table changes, no locks on existing tables, no backfill, no foreign keys or secondary indexes.
Old code works on the new schema (it ignores the tables; a leftover `ownership.refresh` job is not claimed), but the
new code **requires** it, so migrate first:

1. Stop the web app and the worker.
2. Back up the database outside the repository (e.g. `"$HOME/dart-api-backup-before-0013.sql"`, `chmod 600`).
3. `pnpm db:migrate` (applies `0013`)
4. Optionally set `OWNERSHIP_ENABLED` and `OWNERSHIP_REFRESH_DAYS` in `.env` (see `.env.example`).
5. Start the new build (web and worker).

After the first start the worker loads the ownership data of every watched company: 14 OpenDART calls plus the `D001`
list pages per company (about 154 + pages for 11 companies), counted against the daily soft cap. Set
`OWNERSHIP_ENABLED=false` to postpone this (the admin refresh route still works).

To roll back, restore the backup and check out the previous commit. A manual SQL is in `docs/DATA_MODEL.md`; it is
lossy (the loaded ownership data is deleted and is loaded again after migrating forward; `ownership` ledger rows are
kept). Run it before every other rollback (order 0013 → 0012 → 0011 → 0010 → 0009 → 0008 → 0007 → 0006 → 0005 →
0004).

## Local deployment (Docker Compose)

Runs the web, the worker and a migration step in containers next to the same Postgres container the dev flow uses
(service `db`, volume `dart_api_pgdata`). The host needs only Docker; Node is not required.

```bash
cp .env.example .env                                         # skip if you already have a .env
docker compose build
docker compose run --rm --no-deps migrate node dist/hash-password.js   # hidden prompt; paste the output into ADMIN_PASSWORD_HASH
openssl rand -base64 48                                      # → SESSION_SECRET
openssl rand -base64 32                                      # → APP_ENCRYPTION_KEY
# fill in OPENDART_API_KEY, then:
docker compose up -d
```

Then open exactly `http://127.0.0.1:3000` (or `http://127.0.0.1:$DART_WEB_PORT`). Without `openssl`, generate a key
with `docker compose run --rm --no-deps migrate node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`.

What `docker compose up -d` does:

- `db` starts (unchanged dev definition: `127.0.0.1:${DART_DB_PORT:-54339}`, volume `dart_api_pgdata`).
- `migrate` runs once in guarded mode (`node dist/migrate.js --guard`):
  - empty database → applies every migration;
  - database already up to date → does nothing (`no pending`) and exits 0;
  - database with data **and** pending migrations → applies nothing, prints the pending migrations and the
    backup/apply commands, and exits with code 3. `web` and `worker` then do not start. A database counts as "with
    data" when it has migration records **or** any table in the `public` schema;
  - database **ahead of the image** (it has a migration applied that the image's journal does not know, for example
    after `pnpm db:migrate` on a newer branch) → changes nothing, exits with code 3 and asks you to rebuild the image
    from the commit that contains the last applied migration (or later). Old code never starts on a newer schema.
  - The check and the apply run on one database session under an advisory lock, so a concurrent `pnpm db:migrate`
    waits instead of racing; lock waits are capped (`lock_timeout` 30 s) and each connection attempt times out after
    5 s.
- `web` (Next.js standalone, image `dart-api-web:${DART_IMAGE_TAG:-local}`) listens on `127.0.0.1:${DART_WEB_PORT:-3000}` only. Its
  healthcheck calls `GET /api/health`.
- `worker` (image `dart-api-worker:${DART_IMAGE_TAG:-local}`, no ports) runs the scheduler and job lanes. Its healthcheck reads a
  heartbeat file (`WORKER_HEARTBEAT_FILE`) written after every successful scheduler tick; it is informational, a
  crashed worker is restarted by `restart: unless-stopped`.

Configuration:

- The containers read your `.env` (or the file named by `DART_ENV_FILE`) at run time; nothing from it is baked into the
  images (`.env*` is excluded by `.dockerignore`).
- Compose overrides three values: `DATABASE_URL` (the in-network `db:5432`) and `APP_BASE_URL`
  (`http://127.0.0.1:${DART_WEB_PORT:-3000}`) for `web`, `worker` and `migrate`, and the worker's `OLLAMA_BASE_URL`
  (`${DART_OLLAMA_BASE_URL:-http://host.docker.internal:11434}`). `APP_BASE_URL` must match the URL you open: admin
  requests fail the same-origin check otherwise, and the worker uses it for the Slack "상세 보기" links.
- Image tags default to `local` (`dart-api-web:local`, `dart-api-worker:local`). `DART_IMAGE_TAG` changes the tag;
  the Docker smoke test (`pnpm test:docker`) uses its own tag so it never replaces the deployment images.
- Compose interpolates `$` in `.env`. The generated hash and keys contain no `$`; if another value does, wrap it in
  single quotes.
- Ollama runs natively on the host. Docker Desktop (macOS) reaches it at `host.docker.internal`. On Linux, Ollama
  bound to `127.0.0.1` is not reachable from the Docker bridge: bind it to the bridge address (`OLLAMA_HOST`) or set
  `DART_OLLAMA_BASE_URL`.

Coexistence with the dev flow:

- Dev and deployment share the same database. Run one stack at a time: stop `web` and `worker`
  (`docker compose stop web worker`) before `pnpm dev` / `pnpm dev:worker` — port 3000 is the same, and two workers
  would double the scheduling. Or set `DART_WEB_PORT` for the containers.
- `docker compose up -d db` still starts only Postgres; integration tests and E2E keep using the dev flow.
- Every `docker compose` command, including `up -d db`, `exec db …` and `down`, now needs `.env` (or the file named
  by `DART_ENV_FILE`) to exist, because the app services declare it as a required `env_file`. Create it with
  `cp .env.example .env` first.

Upgrades and migrations:

```bash
docker compose up -d --build
```

If `migrate` stops with pending migrations (exit code 3, see `docker compose logs migrate`), back up first, apply
explicitly, then start again:

```bash
docker compose exec -T db pg_dump -U dart -d dart_api > "$HOME/dart-api-backup-$(date +%Y%m%d-%H%M%S).sql"
docker compose run --rm migrate node dist/migrate.js
docker compose up -d
```

If `migrate` stops because the database is ahead of the image (exit code 3, "마이그레이션 저널에 없는"), check out
the commit that contains the last migration applied to the database (or a later one) and run
`docker compose up -d --build`. The database is not changed.

Migrations are forward-only (drizzle has no down migrations). A failed migration rolls back on its own, but a
migration that succeeds and turns out to be wrong can only be undone from the backup. To restore the plain-SQL dump
above (this replaces the whole `dart_api` database; stop `pnpm dev` / `pnpm dev:worker` too). Run the `DROP` only after
the first line confirms the dump ends with `PostgreSQL database dump complete`:

```bash
# check the dump is complete first: a failed backup can leave an empty file
tail -n 3 "$HOME/dart-api-backup-<timestamp>.sql" | grep -q 'PostgreSQL database dump complete' || echo 'backup incomplete: do not restore'
docker compose stop web worker
docker compose exec -T db psql -U dart -d postgres -c 'DROP DATABASE dart_api WITH (FORCE)' -c 'CREATE DATABASE dart_api'
docker compose exec -T db psql -U dart -d dart_api -v ON_ERROR_STOP=1 --single-transaction < "$HOME/dart-api-backup-<timestamp>.sql"
```

Then build the image from the commit the backup was taken with (`docker compose up -d --build`); a newer image
would find the restored database behind it and stop with pending migrations again.

Stop and roll back: `docker compose stop web worker` (or `docker compose rm -sf web worker migrate`) and return to
`pnpm dev`; the database is untouched. Images can be removed with
`docker image rm dart-api-web:local dart-api-worker:local` (or the tag set in `DART_IMAGE_TAG`).

**Never run `docker compose down -v`**: it deletes the `dart_api_pgdata` volume with all local data.

## Scripts

| Script                                                        | Purpose                                                                  |
| ------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `pnpm dev` / `pnpm build` / `pnpm start`                      | Next.js web                                                              |
| `pnpm dev:worker` / `pnpm build:worker` / `pnpm start:worker` | Worker (tsx in dev, tsup bundle `dist/worker.js` in prod)                |
| `pnpm db:generate`                                            | Generate SQL migrations from `src/db/schema` into `drizzle/`             |
| `pnpm db:migrate` / `pnpm db:migrate:test`                    | Apply migrations to `DATABASE_URL` / `TEST_DATABASE_URL`                 |
| `pnpm lint` / `pnpm typecheck` / `pnpm format`                | Static checks                                                            |
| `pnpm test` / `pnpm test:integration` / `pnpm test:e2e`       | Unit / integration (real Postgres) / Playwright E2E                      |
| `pnpm hash-password`                                          | Create the scrypt hash for `ADMIN_PASSWORD_HASH`                         |
| `pnpm test:docker`                                            | Container smoke test (isolated compose project, not part of `pnpm test`) |
| `pnpm auth:clear-throttle [-- --all]`                         | Break-glass: delete failed login attempts (lifts throttling)             |
| `pnpm spike:*`                                                | OpenDART / LLM spikes (see below)                                        |
| `pnpm eval:qa --phase=…`                                      | Local annual-report Q&A evaluation (not CI, see below)                   |
| `pnpm eval:fin --phase=…`                                     | Local financial-data golden evaluation (not CI, see below)               |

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

## Annual-report Q&A evaluation (local, not CI)

`scripts/eval/qa-eval.ts` measures the Q&A retrieval and answers on one real report (Samsung Electronics, rcept
`20260310002820`) in a disposable database. It runs the real job handlers (`report.discover` → `document.fetch` →
`report.index`, and `qa.answer` through the product `createQaQuestion` path) without the scheduler, so nothing else
calls OpenDART. It is not referenced by `pnpm test*`, Vitest or Playwright. Results and the method are written up
in the P2-M5 evaluation document under `docs/research/`.

Prerequisites: `docker compose up -d db`, a running Ollama with `bge-m3` (and `qwen3:8b` for the answer phase), and
`.env` with `DATABASE_URL` pointing at `localhost:54339` (only host, port and credentials are reused),
`OPENDART_API_KEY` and `OLLAMA_EMBED_MODEL=bge-m3`. `LLM_PROVIDER`, `OLLAMA_MODEL`, `ANTHROPIC_*` and `OPENAI_*` are
ignored: generation is always local `qwen3:8b`.

```bash
pnpm eval:qa --phase=index                     # create dart_api_eval, discover + fetch (2 OpenDART calls) + index, dump cache
pnpm eval:qa --phase=restore                   # rebuild dart_api_eval from the cache dump (no OpenDART, no embedding)
pnpm eval:qa --phase=measure --golden=<questions.json> [--variants=K0,K1] [--reps=30]
pnpm eval:qa --phase=retrieval --golden=<questions.json> --labels=<labels.json> [--dry-validate] [--variants=…|product]
pnpm eval:qa --phase=answer --golden=<questions.json> --labels=<labels.json>
pnpm eval:qa --phase=drop                      # drop dart_api_eval (the cache dump stays)
```

Guards, all enforced in code (the script exits non-zero on any violation):

- **Database**: only `localhost`/`127.0.0.1` port `54339`, and only the database `dart_api_eval` (never `dart_api`
  or `dart_api_test`). Connection strings are masked in every line.
- **Network**: every `fetch` goes through a guard. Only the local Ollama origin is allowed, plus the OpenDART origin
  during `index`, capped at 3 calls (2 expected).
- **Provider**: generation is rejected unless it is Ollama `qwen3:8b`. The script never calls Claude or OpenAI.
- **Models**: `bge-m3` and `qwen3:8b` are unloaded at the end of each phase and on exit (also on Ctrl+C), and
  `/api/ps` is printed before and after.
- **Questions**: `--golden` must match `--expect-sha256` (default: the frozen P2-M5 set).

The cache (`pg_dump -Fc` of `dart_api_eval`, about 8 MB) and the cached question vectors go to `EVAL_CACHE_DIR`
(default `$HOME/dart-api-eval`, directory mode 700, files mode 600). The dump holds the public report text, so keep
it outside the repository. Raw outputs (counts, ranks, timings and statuses only, no report or answer text) go to
`spikes-output/p2m5-eval/` (git-ignored).

## Financial-data golden evaluation (local, not CI)

`scripts/eval/fin-golden.ts` checks the stored key accounts (`fin_key_account`) against the actual 사업보고서
documents for 삼성전자, 현대해상, 써니전자 and 코오롱티슈진, fiscal years 2024 and 2025 (P3-24). It is not referenced by
`pnpm test*`, Vitest or Playwright. Method and results are written up in the P3-M4 evaluation document under
`docs/research/`.

```bash
pnpm eval:fin --phase=fetch        # download the 8 report ZIPs (OpenDART document.xml, hard cap 10 calls) into the cache
pnpm eval:fin --phase=extract      # financial-statement table rows from the cached ZIPs → spikes-output/p3m4-fin-golden/
pnpm eval:fin --phase=compare --truth=<truth.json> --expect-sha256=<hex>
pnpm eval:fin --phase=crosscheck   # 0 calls: fin_key_account vs stored raw full statements (same DART data family)
pnpm eval:fin --phase=drop         # drop dart_api_eval (the cache stays)
```

Guards: `fetch` writes its ledger rows only in the throwaway database `dart_api_eval` (localhost:54339), checks the
call cap before every call, and reuses cached ZIPs. `fetch` (target lookup), `compare` and `crosscheck` read the dev database `dart_api` only
on `localhost:54339`, inside a `READ ONLY` transaction, with SELECT statements only. Connection strings are masked.
ZIPs go to `EVAL_CACHE_DIR` (default `$HOME/dart-api-eval`, mode 700/600), outside the repository.

## Login throttling and proxies

Failed logins are always limited globally (100 per 15 minutes, regardless of IP). A per-IP limit (5 per 15 minutes)
applies **only** when a real client IP is known through trusted proxies. This depends on `TRUSTED_PROXY_HOPS`:

- `0` (default) — `X-Forwarded-For` and `X-Real-IP` are **ignored** because any client can forge them. There is no
  per-IP limit (a shared bucket would let anyone lock the admin out with 5 failures); only the global cap applies.
  This is meant for a local-first, single-admin deployment: bind the web server to loopback so it is not reachable
  directly from the network: `pnpm exec next start -H 127.0.0.1`.
- `N ≥ 1` — the app sits behind `N` trusted reverse proxies that each append the peer address to
  `X-Forwarded-For` (e.g. nginx `proxy_add_x_forwarded_for`, Caddy). The `N`-th entry from the right is used as the
  client IP and gets the per-IP limit; entries further left are client-controlled and ignored. If that entry is
  missing or not a valid IP, only the global cap applies. The app must then **only** be reachable through that
  proxy, otherwise a client can choose its own IP.

If someone exhausts the global limit and you cannot log in, run on the server:

```bash
pnpm auth:clear-throttle          # delete failed attempts of the current 15-minute window
pnpm auth:clear-throttle -- --all # delete all failed attempts
```

Throttled attempts are logged as `auth.login_throttled` with `scope: "ip" | "global"`. The worker's scheduler tick
also purges expired admin sessions and login attempts older than one day.

## Request limits

Request caps live in the database (`rate_limit_bucket`, one row per bucket), so they survive restarts and are shared by
every web process using the same database. They are fixed windows; a burst at a window boundary can briefly allow up to
twice the limit.

| Bucket                           | Applies to                               | Limit (env, default)                                   |
| -------------------------------- | ---------------------------------------- | ------------------------------------------------------ |
| `admin.mutation` (global)        | every non-GET/HEAD admin API request     | `ADMIN_MUTATION_RATE_LIMIT_PER_MIN` (60 per 60 s)      |
| `llm.connection_test:<provider>` | `POST /api/admin/llm/providers/{p}/test` | `LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR` (10 per 1 h) |

Over the cap the API returns 429 `rate_limited` with `Retry-After`. Unauthenticated (401) and cross-origin (403)
requests are not counted; allowed requests that later fail (400, 404, 409, …) are. The worker's scheduler tick deletes
expired bucket rows. Break-glass, if you need to lift a cap immediately:

```bash
docker compose exec -T db psql -U dart -d dart_api -c 'DELETE FROM rate_limit_bucket;'
```

## Pre-commit secret scan (opt-in)

The repository ships a tracked hook, `.githooks/pre-commit`, that refuses commits containing credentials: `.env`
files (except `.env.example`), root-level SQL dumps, `*.dump`, `*.pem`, `*.key`, and staged lines that look like API
keys, private keys, Slack webhooks, scrypt hashes or secret `.env` assignments. It runs
[gitleaks](https://github.com/gitleaks/gitleaks) (`gitleaks protect --staged`) when it is installed and falls back to
built-in patterns otherwise. The built-in patterns do not detect passwords inside connection strings; install gitleaks
for broader coverage. Enable it once per clone:

```bash
git config core.hooksPath .githooks
```

It is advisory: `git commit --no-verify` skips it. The repository's placeholder values (`example-…`, `EXAMPLE`) are
allowed.

## Security notes

- Secrets live only in `.env` (git-ignored). `OPENDART_API_KEY`, LLM keys and the Slack webhook are read only by
  the worker's env schema.
- LLM API keys saved in the UI are stored only as AES-256-GCM ciphertext (bound to the provider row) plus the last
  4 characters. The web process holds the same symmetric `APP_ENCRYPTION_KEY` as the worker, so it could decrypt
  in principle: decryption is kept out of web code by convention only — it lives in `src/core/llm/decrypt.ts`,
  which web code may not import (ESLint rule + static test) — not by cryptography. The encryption protects keys in
  DB dumps and backups; it does not protect them if the host or `.env` is compromised. Job payloads never contain
  keys, and stored test errors are fixed codes (vendor response bodies are never stored).
- The logger masks registered secrets, `crtfc_key=` query values, Slack webhook URLs, API-key-shaped strings,
  bearer tokens, session cookie values and connection-string passwords.
- `ADMIN_PASSWORD_HASH` is validated (format and scrypt parameter bounds) when the web server starts; an invalid
  value fails with a clear message that never echoes the hash.
- Admin sessions: random 32-byte token in an `HttpOnly`, `SameSite=Strict` cookie (`Secure` and `__Host-` prefix
  when `APP_BASE_URL` is https). Only an HMAC of the token is stored. At most 2 password verifications run at once.
- `src/proxy.ts` sets a per-request nonce CSP, `frame-ancestors 'none'`, `nosniff` and `Referrer-Policy`, plus
  `Strict-Transport-Security: max-age=31536000` when `APP_BASE_URL` is https.
- Mutating requests need `X-Requested-With: fetch` in addition to the same-origin check (CSRF defence in depth).
- `src/instrumentation.ts` validates the web env when `next start` / `next dev` boots, so a bad
  `ADMIN_PASSWORD_HASH` or `SESSION_SECRET` fails at startup (key names only, never values). `next build` does not
  need the runtime env.
- `OPENDART_BASE_URL` must be https (http only for localhost/127.0.0.1/[::1]). OpenDART response bodies are read with
  a size cap (10 MiB for JSON, 100 MiB for ZIP downloads); `corpCode.xml` archives are limited to 64 entries and
  200 MiB of declared XML in total.
- Every OpenDART HTTP attempt is recorded in `api_call_ledger` (never the key). Status `020`, `800` and
  `010/011/012/901` halt all calls (`system_state.dart_halt`); a key change clears a `config_error` halt on worker
  start.

## Data source

출처: 금융감독원 전자공시시스템(DART). Check the OpenDART terms of use before deploying publicly.
