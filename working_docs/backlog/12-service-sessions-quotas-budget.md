# 12 — Service state: SQLite, sessions, Turnstile, quotas, budget
**Status:** todo
**Depends on:** 11
**Human required:** no
**Size:** L
## Goal
The service has its SQLite state store with migrations, retention and backups; daily-salted IP hashing; the `af1.` session token; Turnstile Siteverify; `POST /v1/sessions` complete; persistent rate counters with `Retry-After`; concurrency slots; the spend ledger with the daily budget kill switch and the provider-402 flag; and health reporting the budget state. Agent work is not wired yet.
## Governing documents
- `docs/05-agent-runtime.md` §8 (schema, pragmas, migrations, retention, backups), §9 (cost accounting, ledger, kill switch, 402)
- `docs/03-api-contract.md` §2.1 (order of checks), §4 (sessions, token, Turnstile, test keys), §10 (limits and `Retry-After`), §11
- `docs/06-security-and-abuse.md` §4.2-4.5 (budget, Turnstile, quotas, IP), §4.7 (slots), §9 (IP hashing, retention)
- `docs/10-configuration-reference.md` §2.1, §2.5, §2.7
- `AGENTS.md` (tests never call Turnstile)
- `00-spec-feedback.md` S11 (hostname check with test keys), S14 (test keys versus no network in tests), S27 (fixed constants), S35 (jobs while suspended), S48 (life counters)
## Scope
### In
- `better-sqlite3` database at `ASKFOLIO_DATA_DIR/db/askfolio.sqlite`, pragmas `journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout=5000`, `foreign_keys=ON`; numbered SQL migrations under `packages/service/migrations/` tracked by `PRAGMA user_version`; migration 001 = the schema of `docs/05` §8 verbatim.
- Clock abstraction (UTC; injectable for tests); `day` strings `YYYY-MM-DD`.
- IP hashing: `HMAC-SHA256(daily salt, ip or /64)`, hex truncated to 32 chars; salt 32 random bytes per UTC day in `daily_salts`.
- Session token per `docs/03` §4.2: `af1.` + base64url payload `{ v: 1, sid, iat, exp }` + base64url HMAC-SHA256 with `ASKFOLIO_SESSION_SECRET`; verification order and indistinguishable `401 unauthorized`; length ≤ 256; constant-time compare; row lookup (absent or revoked → 401).
- Turnstile client: `POST https://challenges.cloudflare.com/turnstile/v0/siteverify` with `secret`, `response`, `remoteip`, `idempotency_key` (UUID reused for one retry on network error), timeout 5 s; accept only `success: true`, and unless a documented test secret is configured, `hostname` equal to the host of an allowed origin and `action` (when present) equal to `askfolio_session`; `localhost` also accepted when `ASKFOLIO_ENV=development` (S11); unreachable → `503 service_unavailable`; injectable `fetch`.
- `POST /v1/sessions`: order of checks, body `{ turnstileToken }` 1..2048, `rate_limited` above `ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR`, `budget_exhausted`, Turnstile, row creation, `201` with `token`, `expiresAt`, `limits` from configuration.
- Rate counters (`rate_counters`, windows `hour`, `day`, `life`), atomic check-then-increment API, `Retry-After` = seconds until the window frees a slot (session quotas: until session expiry); keys `session:<id>:msg`, `session:<id>:job`, `session:<id>:offtopic`, `ip:<hash>:msg`, `ip:<hash>:sessions`, `ip:<hash>:job`.
- Concurrency slots: global `ASKFOLIO_MAX_CONCURRENT_STREAMS` and per session `ASKFOLIO_MAX_STREAMS_PER_SESSION`, in memory, released in `finally`; exhausted → `429` with `Retry-After: 5`.
- Spend ledger: `recordSpend({ kind, requestId, model, tokens…, costUsd, costSource })` inserting `spend_ledger` and updating `daily_spend.total_usd` in one transaction; `computeConfiguredCost()` with the four `ASKFOLIO_LLM_PRICE_*`; judge estimate helper (`ceil(chars/3)` × judge price).
- Budget gate: refuse when `total_usd + 0.05 × in-flight turns ≥ ASKFOLIO_DAILY_BUDGET_USD`; set `exhausted_at`; provider-402 in-memory flag until next 00:00 UTC; in-memory budget state mirror feeding health; `Retry-After` = seconds until 00:00 UTC.
- Session revocation API (used by the off-topic limit in 16).
- Retention job at startup and hourly, one transaction per statement, the six rules of `docs/05` §8; daily backup at 03:30 UTC with `db.backup()` to `db/backups/askfolio-YYYYMMDD.sqlite`, keeping `ASKFOLIO_BACKUP_KEEP_DAYS`.
### Out (explicitly deferred to which task)
- Counting chat and job-offer messages, conversation tables usage, question log writes: 16, 17.
## Deliverables
- `packages/service/migrations/001_initial.sql`, `packages/service/src/state/{db,migrate,clock,ip-hash,sessions,token,turnstile,rate-limits,slots,spend,budget,retention,backup}.ts`, `packages/service/src/routes/sessions.ts`
- `packages/service/test/state/*.test.ts`, `packages/service/test/routes/sessions.test.ts`
## Acceptance criteria
1. A fresh database reaches `user_version = 1` with exactly the tables and indexes of `docs/05` §8; reopening applies nothing.
2. Token tests: tampered payload, tampered MAC, expired token, revoked session, purged row, token signed with a previous secret, 257-character token, two-part token — all `401` with the same body.
3. `POST /v1/sessions` with a stubbed Siteverify returning success gives `201` and a token that verifies; `success: false` → `403 turnstile_failed`; timeout → `503 service_unavailable` after one retry with the same `idempotency_key`; hostname mismatch with a production secret → `403`.
4. The 21st session from one IP in one UTC hour → `429` with `Retry-After` equal to the seconds left in the hour (fake clock); a rejected request consumes no counter.
5. Ledger: inserting rows updates `daily_spend.total_usd` atomically; reaching the budget makes the gate refuse and health report `"exhausted"`; the next UTC day (fake clock) resets; a provider-402 flag refuses until 00:00 UTC.
6. Slots: the ninth concurrent acquisition fails with `Retry-After: 5`; slots are released after a thrown error and after an abort.
7. Retention deletes exactly the rows each rule targets (fixtures straddling every threshold), including `life` counters of purged sessions (S48) and salts of past days.
8. Backup writes `askfolio-YYYYMMDD.sqlite` and prunes beyond the keep count (fake clock).
9. No automated test performs a network request (a test fails if global `fetch` is called without the stub).
## Verification
```bash
pnpm --filter @askfolio/service test -- state routes/sessions
pnpm build
data=$(mktemp -d) && node scripts/dev/make-fixture-store.mjs "$data"
ASKFOLIO_ENV=development ASKFOLIO_LLM_API_KEY=dummy ASKFOLIO_DATA_DIR="$data" node packages/service/dist/main.js & pid=$!
curl -s -X POST localhost:8787/v1/sessions -H "Origin: http://localhost:5173" -H "Content-Type: application/json" -d '{"turnstileToken":"XXXX.DUMMY.TOKEN.XXXX"}'   # 201, token starts with af1.
curl -s -o /dev/null -w "%{http_code}\n" -X POST localhost:8787/v1/sessions -H "Content-Type: application/json" -d '{"turnstileToken":"x"}'   # 403 (no Origin)
kill -TERM $pid; wait $pid
ls "$data/db"                                           # askfolio.sqlite (+ wal files)
pnpm lint && pnpm typecheck && pnpm test
```
## Notes for the implementer
- The manual `curl` above calls Cloudflare's real Siteverify with the always-pass test secret (network required); automated tests stub it (S14).
- The `0.05` USD reservation, 5 s Siteverify timeout and 03:30 UTC backup time are fixed values (S27): define them as named constants in `@askfolio/shared` `limits.ts`, not inline.
- S35: a suspended Fly machine misses hourly and 03:30 timers; run retention and a missed-backup check also when a wall-clock gap is detected (reuse the gap detector of task 14 later; for now, run on startup and on the hourly timer).
- `better-sqlite3` is synchronous: keep transactions short; one writer, one process.
- Store `expires_at` in epoch ms; the token `exp` is in seconds.
- If the session runs out, split retention and backups into `12a`.
## Execution notes
