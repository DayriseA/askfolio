# 11 — Service skeleton: HTTP, CORS, health, snapshot loading
**Status:** todo
**Depends on:** 10a
**Human required:** no
**Size:** L
## Goal
`@askfolio/service` starts as one Node process: validated configuration (refuses to start when invalid), structured logging with redaction, an HTTP server with the conventions, error bodies, CORS and origin rules of the API contract, the shared request pipeline in the order of checks, `GET /v1/health` (with its `state` field), the snapshot loaded once at startup from the read-only `ASKFOLIO_SNAPSHOT_DIR` with the private-project/judge-key rule, and graceful shutdown. There is no hot swap, no watching and no polling (D20). POST routes exist as stubs answering `503 service_unavailable` after the generic checks.
## Governing documents
- `docs/03-api-contract.md` §1 (conventions, client IP, 404/405), §2 and §2.1 (errors, order of checks), §3 (CORS), §9 (health, served from memory, required `state` field), §11 (SIGTERM)
- `docs/05-agent-runtime.md` §10 (snapshot loading at startup, no hot swap, across restarts)
- `docs/02-architecture.md` §3.2, §5.3 (snapshot in the image, judge key rule), §12
- `docs/04-snapshot-and-manifest.md` §3.3 (validation), §9.1 rule 5 (snapshot version name), §10 (snapshot read-only)
- `docs/06-security-and-abuse.md` §4.5 (origin, client IP), §4.7 (server timeouts), §7 (process: SIGTERM, `kill_timeout`), §8 (redaction), §9 (request logs)
- `docs/10-configuration-reference.md` §2.7 (`ASKFOLIO_SNAPSHOT_DIR`), §7
- `docs/decisions/D20-snapshot-shipped-in-owner-image.md`
- `00-spec-feedback.md` S09 (answered: Hono), S10 (answered: production requires real Turnstile keys), S12 (startup with private project and no judge key, settled by D20), S44 (IPv4-mapped addresses), S45 (absent `Origin`)
## Scope
### In
- `src/main.ts`: parse config with `parseServiceConfig(process.env)`; on errors print one line per invalid variable and exit 1; log warnings (test Turnstile keys, random dev session secret, unknown `ASKFOLIO_*` names, default prices with a non-OpenRouter base URL, in-memory state store in development).
- Logger (default `pino`) at `ASKFOLIO_LOG_LEVEL`, JSON on stdout, redaction of secret fields, `authorization` headers, session and Turnstile tokens; request log line with request id, route, status, latency, scope, error code, IP hash placeholder (filled in 12); never bodies.
- HTTP server: Hono on `@hono/node-server` (S09 answer), `ASKFOLIO_PORT`; `headersTimeout` 10 s, `requestTimeout` 30 s for non-SSE routes, `keepAliveTimeout` 5 s set on the Node server returned by `serve()`; Hono routing; unknown path `404 not_found`; known path wrong method `405 invalid_request` with `Allow`; JSON responses with `Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`; `internal_error` with request id logged, no detail in body.
- CORS per §3, with Hono's CORS middleware configured (or wrapped) to produce exactly these headers and refusals: preflight `204` with the exact headers for allowed origins on the three POST paths, `403 origin_not_allowed` without CORS headers otherwise; POST responses carry `Access-Control-Allow-Origin`, `Vary: Origin`, `Access-Control-Expose-Headers: Retry-After`; health `Access-Control-Allow-Origin: *`; never `Access-Control-Allow-Credentials`.
- Request pipeline helpers in the order of §2.1: origin → `Content-Type` → body size (reject while reading, before parsing) → bearer token hook (12) → schema → scope (against the loaded snapshot) → concurrency hook (12) → admission hook (one state store mutation: session, conversation, quotas, budget; 12 and 16) → PDF extraction hook (17) → stream opens. Each step a function; a rejection consumes nothing.
- Client IP: header named by `ASKFOLIO_CLIENT_IP_HEADER` (default `fly-client-ip`, empty = socket), `X-Forwarded-For` ignored, IPv4-mapped IPv6 unwrapped, IPv6 reduced to /64 (exported helper; hashing in 12).
- Snapshot loading (`src/snapshot/load.ts`): read `ASKFOLIO_SNAPSHOT_DIR` once at startup, validate it with `validateSnapshot` (task 04), build an immutable `SnapshotVersion { name, dir, manifest, tiers, scopeBlockCache }` with `name = snapshotVersionOf(manifest.builtAt)`; directory absent or empty, unsupported `formatVersion` or invalid content → the service starts, health reports `snapshot: null` and chat and job-offer requests get `503 service_unavailable`; a `private` project without `ASKFOLIO_JUDGE_API_KEY` → error logged and exit 1. The service never writes to the directory, which is root-owned and read-only in the owner image.
- `GET /v1/health` from memory, never touching the state store: `version` (service `package.json`), `snapshot`, `budget` (from a budget-state provider, `"ok"` until 12), `state` (from a state-status provider, `"ok"` until 12a), `turnstileSiteKey`.
- SIGTERM: new POSTs get `503 service_unavailable`; open streams may finish (the platform's `kill_timeout` is 30 s); close the server; exit 0.
- POST stubs for `/v1/sessions`, `/v1/chat`, `/v1/job-offer`: run origin and content-type checks, then `503 service_unavailable`.
### Out (explicitly deferred to which task)
- State store selection, sessions, Turnstile, budget: 12. Degraded mode and the health `state` value: 12a. Tools and agent: 13-15. Chat and SSE: 16. Job offer: 17.
## Deliverables
- `packages/service/src/{main,app,http-errors,cors,pipeline,client-ip,logger,health,shutdown}.ts` (`app.ts` builds the Hono app), `packages/service/src/snapshot/{load,version}.ts`
- `packages/service/test/{cors,pipeline,health,snapshot-load,config-startup,logging}.test.ts`
- `packages/service/package.json` scripts `start` (`node dist/main.js`)
## Acceptance criteria
1. Starting with an invalid variable (for example `ASKFOLIO_PORT=0`) exits 1 and prints the variable name without its value.
2. Health with an empty or absent snapshot directory returns `200` with `snapshot: null`, `budget: "ok"`, `state: "ok"`, the configured site key, `Access-Control-Allow-Origin: *`, `Cache-Control: no-store`; the body passes `HealthResponse`.
3. With a fixture snapshot from `make-fixture-snapshot.mjs`, health reports `snapshot.version` equal to the version the script printed and `formatVersion: 1`; the snapshot is loaded once (a change to the directory after startup is not seen until a restart, asserted by modifying a fixture copy).
4. A snapshot with a private project and no judge key: startup exits 1 with a logged error naming the rule.
5. Unsupported `formatVersion` or an invalid snapshot at startup: health `snapshot: null`, POST stubs keep their generic checks, and the error is logged.
6. The loader works on a read-only snapshot (files `0444`, directories `0555`, under `os.tmpdir()`) and opens nothing for writing (asserted with a spy on `fs` open flags or by running as a user without write permission).
7. CORS: preflight from an allowed origin returns `204` and exactly the headers of §3; from an unlisted or absent origin `403 origin_not_allowed` with no CORS headers; POST without `Origin` is `403`.
8. A body larger than `ASKFOLIO_MAX_JSON_BODY_BYTES` is rejected `413` before the full body is read (test streams a large body and asserts the socket is not drained to the end); wrong `Content-Type` is `415`.
9. `GET /v1/unknown` → `404 not_found`; `GET /v1/chat` → `405 invalid_request` with `Allow: POST, OPTIONS`.
10. `X-Forwarded-For` is ignored; `Fly-Client-IP` is honoured; `::ffff:1.2.3.4` becomes `1.2.3.4`; two IPv6 addresses in the same /64 map to the same key.
11. A log capture test shows no secret value, token or request body in any line.
## Verification
```bash
pnpm --filter @askfolio/service test
pnpm build
snap=$(mktemp -d) && node scripts/dev/make-fixture-snapshot.mjs "$snap" --read-only        # prints the version
ASKFOLIO_ENV=development ASKFOLIO_LLM_API_KEY=dummy ASKFOLIO_SNAPSHOT_DIR="$snap" node packages/service/dist/main.js & pid=$!
sleep 2; curl -s localhost:8787/v1/health               # snapshot.version equals the printed version; state "ok"
curl -s -o /dev/null -w "%{http_code}\n" -X OPTIONS -H "Origin: https://evil.example" localhost:8787/v1/chat   # 403
curl -s -o /dev/null -w "%{http_code}\n" -X OPTIONS -H "Origin: http://localhost:5173" -H "Access-Control-Request-Method: POST" localhost:8787/v1/chat   # 204
kill -TERM $pid; wait $pid; echo "exit=$?"           # exit=0
pnpm lint && pnpm typecheck && pnpm test
```
## Notes for the implementer
- S12 is settled by D20: there is no swap any more, so a snapshot with a private project and no judge key is refused only at startup, fatally, as `docs/02` §5.3, `docs/05` §10 and `docs/10` §7 now all say.
- S09 answer: Hono on `@hono/node-server` (CORS middleware, `streamSSE` helper in task 16, Zod validation of bodies); logger `pino` with `redact` paths. Keep the order of checks of §2.1 explicit: origin and body-size middleware first, Zod validation after the bearer-token hook; enforce the body size while reading (Hono `bodyLimit` or equivalent); map every validation failure to the API error codes, never Hono's default error bodies.
- S10 answer: production refuses to start without real Turnstile keys (task 03 schema); fix the wording of `docs/03` §4.3 (site key default) in this task's commit.
- A snapshot produced by task 09 is the expected test fixture; `writeFixtureSnapshot` or `make-fixture-snapshot.mjs` is acceptable for unit tests.
- Never read `process.env` outside the config parse in `main.ts`; pass the frozen config explicitly.
- Health is served from memory: the budget and state providers are in-memory mirrors maintained by tasks 12 and 12a; health never calls the state store or the snapshot directory.
- In local development, `push --target local:<checkout>/snapshot` (task 10) writes the snapshot that `deploy/docker-compose.yml` mounts at `/snapshot`; the service sees a new one only after a restart.
## Execution notes
