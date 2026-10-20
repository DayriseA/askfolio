# 11 — Service skeleton: HTTP, CORS, health, snapshot hot swap
**Status:** todo
**Depends on:** 10
**Human required:** no
**Size:** L
## Goal
`@askfolio/service` starts as one Node process: validated configuration (refuses to start when invalid), structured logging with redaction, an HTTP server with the conventions, error bodies, CORS and origin rules of the API contract, the shared request pipeline in the order of checks, `GET /v1/health`, the snapshot store reader with atomic hot swap and the private-project/judge-key rule, and graceful shutdown. POST routes exist as stubs answering `503 service_unavailable` after the generic checks.
## Governing documents
- `docs/03-api-contract.md` §1 (conventions, client IP, 404/405), §2 and §2.1 (errors, order of checks), §3 (CORS), §9 (health), §11 (SIGTERM)
- `docs/05-agent-runtime.md` §10 (startup, watching, atomic swap, in-flight pinning)
- `docs/02-architecture.md` §3.2, §5.3 (judge key rule), §12
- `docs/06-security-and-abuse.md` §4.5 (origin, client IP), §4.7 (server timeouts), §8 (redaction), §9 (request logs)
- `docs/10-configuration-reference.md` §6
- `00-spec-feedback.md` S09 (answered: Hono), S10 (answered: production requires real Turnstile keys), S12 (startup with private project and no judge key), S44 (IPv4-mapped addresses), S45 (absent `Origin`)
## Scope
### In
- `src/main.ts`: parse config with `parseServiceConfig(process.env)`; on errors print one line per invalid variable and exit 1; log warnings (test Turnstile keys, random dev session secret, unknown `ASKFOLIO_*` names, default prices with a non-OpenRouter base URL).
- Logger (default `pino`) at `ASKFOLIO_LOG_LEVEL`, JSON on stdout, redaction of secret fields, `authorization` headers, session and Turnstile tokens; request log line with request id, route, status, latency, scope, error code, IP hash placeholder (filled in 12); never bodies.
- HTTP server: Hono on `@hono/node-server` (S09 answer), `ASKFOLIO_PORT`; `headersTimeout` 10 s, `requestTimeout` 30 s for non-SSE routes, `keepAliveTimeout` 5 s set on the Node server returned by `serve()`; Hono routing; unknown path `404 not_found`; known path wrong method `405 invalid_request` with `Allow`; JSON responses with `Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`; `internal_error` with request id logged, no detail in body.
- CORS per §3, with Hono's CORS middleware configured (or wrapped) to produce exactly these headers and refusals: preflight `204` with the exact headers for allowed origins on the three POST paths, `403 origin_not_allowed` without CORS headers otherwise; POST responses carry `Access-Control-Allow-Origin`, `Vary: Origin`, `Access-Control-Expose-Headers: Retry-After`; health `Access-Control-Allow-Origin: *`; never `Access-Control-Allow-Credentials`.
- Request pipeline helpers in the order of §2.1: origin → `Content-Type` → body size (reject while reading, before parsing) → bearer token hook (12) → schema → scope (against the pinned snapshot) → conversation hook (16) → quotas hook (12) → budget hook (12) → stream opens. Each step a function; a rejection consumes nothing.
- Client IP: header named by `ASKFOLIO_CLIENT_IP_HEADER` (default `fly-client-ip`, empty = socket), `X-Forwarded-For` ignored, IPv4-mapped IPv6 unwrapped, IPv6 reduced to /64 (exported helper; hashing in 12).
- Snapshot store: read `ASKFOLIO_DATA_DIR/snapshots/current`, load and validate `versions/<name>/` with `validateSnapshot`, build immutable `SnapshotVersion { name, dir, manifest, tiers }`; no valid snapshot → health `snapshot: null`; private project without `ASKFOLIO_JUDGE_API_KEY` → exit 1 at startup, refused at hot swap (previous version kept, error logged); `fs.watch` on `snapshots/` plus poll every `ASKFOLIO_SNAPSHOT_POLL_MS`; swap a single reference; `acquireSnapshot()` for in-flight pinning.
- `GET /v1/health` from memory: `version` (service `package.json`), `snapshot`, `budget` (from a budget-state provider, `"ok"` until 12), `turnstileSiteKey`.
- SIGTERM: new POSTs get `503 service_unavailable`; open streams may finish; close the server; exit 0.
- POST stubs for `/v1/sessions`, `/v1/chat`, `/v1/job-offer`: run origin and content-type checks, then `503 service_unavailable`.
### Out (explicitly deferred to which task)
- SQLite, sessions, Turnstile, quotas, budget: 12. Tools and agent: 13-15. Chat and SSE: 16. Job offer: 17.
## Deliverables
- `packages/service/src/{main,app,http-errors,cors,pipeline,client-ip,logger,health,shutdown}.ts` (`app.ts` builds the Hono app), `packages/service/src/snapshot/{store,version}.ts`
- `packages/service/test/{cors,pipeline,health,snapshot-store,config-startup,logging}.test.ts`
- `packages/service/package.json` scripts `start` (`node dist/main.js`)
## Acceptance criteria
1. Starting with an invalid variable (for example `ASKFOLIO_PORT=0`) exits 1 and prints the variable name without its value.
2. Health with an empty data dir returns `200` with `snapshot: null`, `budget: "ok"`, the configured site key, `Access-Control-Allow-Origin: *`, `Cache-Control: no-store`.
3. After `make-fixture-store.mjs` writes a version and `current` is rewritten to a second version, health reports the new version within `ASKFOLIO_SNAPSHOT_POLL_MS` + 1 s without restart; an in-flight holder of the old `SnapshotVersion` keeps its reference.
4. A store whose current version has a private project and no judge key: startup exits 1 with a logged error; the same version written while running is refused and health keeps the previous version.
5. Unsupported `formatVersion` or invalid snapshot at swap time: previous version kept, error logged.
6. CORS: preflight from an allowed origin returns `204` and exactly the headers of §3; from an unlisted or absent origin `403 origin_not_allowed` with no CORS headers; POST without `Origin` is `403`.
7. A body larger than `ASKFOLIO_MAX_JSON_BODY_BYTES` is rejected `413` before the full body is read (test streams a large body and asserts the socket is not drained to the end); wrong `Content-Type` is `415`.
8. `GET /v1/unknown` → `404 not_found`; `GET /v1/chat` → `405 invalid_request` with `Allow: POST, OPTIONS`.
9. `X-Forwarded-For` is ignored; `Fly-Client-IP` is honoured; `::ffff:1.2.3.4` becomes `1.2.3.4`; two IPv6 addresses in the same /64 map to the same key.
10. A log capture test shows no secret value, token or request body in any line.
## Verification
```bash
pnpm --filter @askfolio/service test
pnpm build
data=$(mktemp -d) && node scripts/dev/make-fixture-store.mjs "$data"
ASKFOLIO_ENV=development ASKFOLIO_LLM_API_KEY=dummy ASKFOLIO_DATA_DIR="$data" node packages/service/dist/main.js & pid=$!
curl -s localhost:8787/v1/health                       # snapshot.version equals $(cat "$data/snapshots/current")
curl -s -o /dev/null -w "%{http_code}\n" -X OPTIONS -H "Origin: https://evil.example" localhost:8787/v1/chat   # 403
curl -s -o /dev/null -w "%{http_code}\n" -X OPTIONS -H "Origin: http://localhost:5173" -H "Access-Control-Request-Method: POST" localhost:8787/v1/chat   # 204
kill -TERM $pid; wait $pid; echo "exit=$?"           # exit=0
pnpm lint && pnpm typecheck && pnpm test
```
## Notes for the implementer
- S12: `docs/02` §5.3 says "previous version keeps serving" at startup too; `docs/05` §10, `docs/06` §6 and `docs/10` §6 say startup is fatal. Implement the fatal exit (no previous version exists at startup) and note the wording in execution notes; do not edit `docs/02` without a decision record.
- S09 answer: Hono on `@hono/node-server` (CORS middleware, `streamSSE` helper in task 16, Zod validation of bodies); logger `pino` with `redact` paths. Keep the order of checks of §2.1 explicit: origin and body-size middleware first, Zod validation after the bearer-token hook; enforce the body size while reading (Hono `bodyLimit` or equivalent); map every validation failure to the API error codes, never Hono's default error bodies.
- S10 answer: production refuses to start without real Turnstile keys (task 03 schema); fix the wording of `docs/03` §4.3 (site key default) in this task's commit.
- A snapshot produced by task 09 is the expected test fixture; a minimal hand-written snapshot fixture (`writeFixtureSnapshot` or `make-fixture-store.mjs`) is acceptable for unit tests.
- Never read `process.env` outside the config parse in `main.ts`; pass the frozen config explicitly.
- `fs.watch` may be unreliable on volumes; the poll is mandatory. Compare the trimmed content of `current`.
- Health must not touch SQLite; budget state will be an in-memory mirror maintained by task 12.
## Execution notes
