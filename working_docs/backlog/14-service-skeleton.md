# 14 — Service skeleton: HTTP, CORS, health, snapshot loading
**Status:** done
**Depends on:** 13
**Human required:** no
**Size:** L
## Goal
`@askfolio/service` starts as one Node process: validated configuration (refuses to start when invalid), structured logging with redaction, an HTTP server with the conventions, error bodies, CORS and origin rules of the API contract, the shared request pipeline in the order of checks, `GET /v1/health` (with its `state` field), the snapshot loaded once at startup from the read-only `ASKFOLIO_SNAPSHOT_DIR` with the private-project/judge-key rule, and graceful shutdown. The snapshot directory is never watched or polled (D3). POST routes exist as stubs answering `503 service_unavailable` after the generic checks.
## Governing documents
- `docs/03-api-contract.md` §1 (conventions, client IP, 404/405), §2 and §2.1 (errors, order of checks), §3 (CORS), §9 (health, served from memory, required `state` field), §11 (SIGTERM)
- `docs/05-agent-runtime.md` §10 (snapshot loading at startup, one snapshot per process, across restarts)
- `docs/02-architecture.md` §3.2, §5.3 (snapshot in the image, judge key rule), §12
- `docs/04-snapshot-and-manifest.md` §3.3 (validation), §9.1 rule 5 (snapshot version name), §10 (snapshot read-only)
- `docs/06-security-and-abuse.md` §4.5 (origin, client IP), §4.7 (server timeouts), §7 (process: SIGTERM, `kill_timeout`), §8 (redaction), §9 (request logs)
- `docs/10-configuration-reference.md` §2.7 (`ASKFOLIO_SNAPSHOT_DIR`), §7
- `docs/decisions/D03-owner-built-snapshot-shipped-in-image.md`
- `00-spec-feedback.md` S09 (answered: Hono), S10 (answered: production requires real Turnstile keys), S44 (IPv4-mapped addresses), S45 (absent `Origin`)
## Scope
### In
- `src/main.ts`: parse config with `parseServiceConfig(process.env)`; on errors print one line per invalid variable and exit 1; log warnings (test Turnstile keys, random dev session secret, unknown `ASKFOLIO_*` names, default prices with a non-OpenRouter base URL, in-memory state store in development).
- Logger (default `pino`) at `ASKFOLIO_LOG_LEVEL`, JSON on stdout, redaction of secret fields, `authorization` headers, session and Turnstile tokens; request log line with request id, route, status, latency, scope, error code, IP hash placeholder (filled in 15); never bodies.
- HTTP server: Hono on `@hono/node-server` (S09 answer), `ASKFOLIO_PORT`; `headersTimeout` 10 s, `requestTimeout` 30 s for non-SSE routes, `keepAliveTimeout` 5 s set on the Node server returned by `serve()`; Hono routing; unknown path `404 not_found`; known path wrong method `405 invalid_request` with `Allow`; JSON responses with `Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`; `internal_error` with request id logged, no detail in body.
- CORS per §3, with Hono's CORS middleware configured (or wrapped) to produce exactly these headers and refusals: preflight `204` with the exact headers for allowed origins on the three POST paths, `403 origin_not_allowed` without CORS headers otherwise; POST responses carry `Access-Control-Allow-Origin`, `Vary: Origin`, `Access-Control-Expose-Headers: Retry-After`; health `Access-Control-Allow-Origin: *`; never `Access-Control-Allow-Credentials`.
- Request pipeline helpers in the order of §2.1: origin → `Content-Type` → body size (reject while reading, before parsing) → bearer token hook (15) → schema → scope (against the loaded snapshot) → concurrency hook (15) → admission hook (one state store mutation: session, conversation, quotas, budget; 15 and 20) → PDF extraction hook (21) → stream opens. Each step a function; a rejection consumes nothing.
- Client IP: header named by `ASKFOLIO_CLIENT_IP_HEADER` (default `fly-client-ip`, empty = socket), `X-Forwarded-For` ignored, IPv4-mapped IPv6 unwrapped, IPv6 reduced to /64 (exported helper; hashing in 15).
- Snapshot loading (`src/snapshot/load.ts`): read `ASKFOLIO_SNAPSHOT_DIR` once at startup, validate it with `validateSnapshot` (task 04), build an immutable `SnapshotVersion { name, dir, manifest, tiers, scopeBlockCache }` with `name = snapshotVersionOf(manifest.builtAt)`; directory absent or empty, unsupported `formatVersion` or invalid content → the service starts, health reports `snapshot: null` and chat and job-offer requests get `503 service_unavailable`; a `private` project without `ASKFOLIO_JUDGE_API_KEY` → error logged and exit 1. The service never writes to the directory, which is root-owned and read-only in the owner image.
- `GET /v1/health` from memory, never touching the state store: `version` (service `package.json`), `snapshot`, `budget` (from a budget-state provider, `"ok"` until 15), `state` (from a state-status provider, `"ok"` until 16), `turnstileSiteKey`.
- SIGTERM: new POSTs get `503 service_unavailable`; open streams may finish (the platform's `kill_timeout` is 30 s); close the server; exit 0.
- POST stubs for `/v1/sessions`, `/v1/chat`, `/v1/job-offer`: run origin and content-type checks, then `503 service_unavailable`.
### Out (explicitly deferred to which task)
- State store selection, sessions, Turnstile, budget: 15. Degraded mode and the health `state` value: 16. Tools and agent: 17-19. Chat and SSE: 20. Job offer: 21.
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
- A snapshot with a private project and no judge key is refused at startup, fatally (`docs/02` §5.3, `docs/05` §10, `docs/10` §7).
- S09 answer: Hono on `@hono/node-server` (CORS middleware, `streamSSE` helper in task 20, Zod validation of bodies); logger `pino` with `redact` paths. Keep the order of checks of §2.1 explicit: origin and body-size middleware first, Zod validation after the bearer-token hook; enforce the body size while reading (Hono `bodyLimit` or equivalent); map every validation failure to the API error codes, never Hono's default error bodies.
- S10 answer: production refuses to start without real Turnstile keys (task 03 schema); fix the wording of `docs/03` §4.3 (site key default) in this task's commit.
- A snapshot produced by task 11 is the expected test fixture; `writeFixtureSnapshot` or `make-fixture-snapshot.mjs` is acceptable for unit tests.
- Never read `process.env` outside the config parse in `main.ts`; pass the frozen config explicitly.
- Health is served from memory: the budget and state providers are in-memory mirrors maintained by tasks 15 and 16; health never calls the state store or the snapshot directory.
- In local development, `push --target local:<checkout>/snapshot` (task 12) writes the snapshot that `deploy/docker-compose.yml` mounts at `/snapshot`; the service sees a new one only after a restart.
## Execution notes

### What was done
- `packages/service/src/main.ts`: the only module that reads `process.env`; parses it with `parseServiceConfig`, starts the service, and on SIGTERM (or SIGINT) shuts down and exits 0. `service.ts` (`startService`): an invalid configuration prints `askfolio service: invalid configuration` then one line per variable (`formatConfigError`, name and rule, never the value) on stderr and exits 1; each configuration warning is logged (`config_warning` with its code and variable names: test Turnstile keys, generated session secret, unknown or other-component variables, default LLM prices off OpenRouter, in-memory state store); the snapshot is loaded; the Hono app is served by `createAdaptorServer` of `@hono/node-server` with `headersTimeout` 10 s, `requestTimeout` 30 s, `keepAliveTimeout` 5 s and `connectionsCheckingInterval` 1 s; a port that cannot be bound exits 1.
- `logger.ts`: pino at `ASKFOLIO_LOG_LEVEL`, JSON on stdout, ISO UTC times, level labels, `redact` paths for authorization, cookie, token, session and Turnstile tokens, secrets and keys (top level and two levels down, `[redacted]`), an error serialiser keeping class, message and stack only. One request log line per request (`event: "request"`, request id, method, route pattern, status, latency, scope, error code, `ipHash: null` until 15); health at `debug`, the rest at `info`; never a body, header value, query string or raw IP.
- `app.ts`: routes `GET /v1/health`, `OPTIONS` and `POST` on `/v1/sessions`, `/v1/chat`, `/v1/job-offer`; `405 invalid_request` with `Allow` on known paths, `404 not_found` otherwise, `500 internal_error` logged with the request id and no detail in the body; the per-IP key computed per request (not logged). `http-errors.ts`: JSON responses with the three headers of §1, error bodies from the shared enum. `cors.ts`: the §3 table written by hand (preflight `204` with the five headers, `403 origin_not_allowed` without CORS headers, POST CORS headers on every response once the origin passed, health `*`, never credentials).
- `pipeline.ts`: `CHECK_ORDER` (origin, shutdown gate, content type, body size, bearer token, schema, scope, concurrency, admission, PDF extraction) and `runChecks`, which runs the checks a route supplies in that order and stops at the first rejection. Implemented checks: origin, shutdown gate, content type (JSON in UTF-8, multipart on job-offer only), body size (a declared `Content-Length` refused before reading, a stream as soon as it passes the limit, `413` with `Connection: close`), schema (UTF-8, JSON, shared Zod schema, any failure `invalid_request`, with an optional classifier for chat's `invalid_scope`), scope (against the loaded snapshot, `503` without one). The bearer-token, concurrency, admission and extraction steps are typed hooks for 15, 20 and 21, with releases run in `finally`. The three POST routes run origin, shutdown gate, content type and body size, then answer `503 service_unavailable`.
- `client-ip.ts`: `resolveClientIp` (trusted header when it holds one address, else the socket; `X-Forwarded-For` never read) and `clientIpKey` (IPv4-mapped addresses unwrapped in any spelling, IPv6 reduced to `xxxx:xxxx:xxxx:xxxx::/64`, zone index dropped).
- `snapshot/load.ts`, `snapshot/version.ts`: `ASKFOLIO_SNAPSHOT_DIR` read once at startup with `validateSnapshot` of `@askfolio/shared/node`, `index.md` read once (checked again against the manifest hash), immutable `SnapshotVersion { name, dir, manifest, index, tiers, scopeBlockCache }` with `name = snapshotVersionOf(manifest.builtAt)`. Absent, empty, invalid or unreadable: `snapshot: null` with a log line (`warn` for absent or empty; `error` for invalid with the first 20 violations, or unreadable with the error code). A `private` project without `ASKFOLIO_JUDGE_API_KEY`: `snapshot_requires_judge_key` logged naming the rule (docs/02 §5.3) and exit 1. Files are opened with `READ_FLAGS` only; nothing is written, watched or polled.
- `health.ts`: `HealthResponse` from memory (service `package.json` version read once, snapshot summary, budget and state providers defaulting to `ok`, site key). `shutdown.ts`: draining flag (new POSTs `503` after the origin check, `Connection: close` on every response while draining), `server.close()` and `closeIdleConnections()`, resolved once open requests have ended.
- `@askfolio/shared` `limits.ts`: `JOB_OFFER_MULTIPART_OVERHEAD_BYTES`, `CORS_MAX_AGE_SECONDS`, `HTTP_HEADERS_TIMEOUT_MS`, `HTTP_REQUEST_TIMEOUT_MS`, `HTTP_KEEP_ALIVE_TIMEOUT_MS`, `HTTP_CONNECTIONS_CHECK_INTERVAL_MS`.
- `packages/service/package.json`: `start` (`node dist/main.js`); dependencies `hono` 4.13.13, `@hono/node-server` 2.1.3, `pino` 10.4.0, `zod` 4.6.7 (exact versions, each released more than two weeks ago). Tests moved under `test/`, with a setup that makes `fetch` throw.
- `docs/03` §4.3: the Turnstile default wording now says that development defaults to the always-pass test keys and that production refuses to start without real keys (S10 answer).

### Decisions and feedback items
- S09 answer applied (Hono on `@hono/node-server`, pino with `redact`), except Hono's `cors` middleware (see Deviations). S10 answer applied (docs/03 §4.3 fixed). S44 and S45 defaults applied. S27 default applied to the new named constants. S56 default relied on (strict request schemas of `@askfolio/shared`), S57 default (an empty `ASKFOLIO_CLIENT_IP_HEADER` selects the socket; warning codes), S58 and S59 defaults through the shared validator.
- Added S75, twelve lettered sub-questions (a) to (l) (`Allow` values and `HEAD` on health, JSON charset and multipart per route, `413` closing the connection, unreadable body, place and CORS headers of the shutdown refusal, CORS headers on error responses, client-IP header fallback, request log fields and levels, unreadable snapshot directory, `index.md` check, server-wide `requestTimeout`, why Hono's `cors` is not used), default applied.

### Deviations
- Hono's `cors` middleware is not used, neither configured nor wrapped: it joins lists without a space (`POST,OPTIONS`), adds `Vary: Access-Control-Request-Headers` and `Access-Control-Expose-Headers` to preflights and never refuses an origin, so its output cannot be the exact §3 table. `src/cors.ts` writes the headers (S75).
- The server is created with `createAdaptorServer` and `listen()` instead of `serve()` (the same Node server), so a failed listen is awaited and exits 1; the timeouts are set on that server.
- `SnapshotVersion` also carries `index` (the text of `index.md`), since docs/05 §10 loads it at startup.
- The POST stubs also run the body-size check (part of the generic checks of acceptance criterion 5), so criterion 8 is tested on the real routes and sockets.

### Verification
- Container: `pnpm --filter @askfolio/service test` 9 files, 99 tests (5 consecutive runs green); `pnpm build` passes; `make-fixture-snapshot.mjs "$snap" --read-only` printed `20261020T151200Z`; health returned `{"version":"0.1.0","snapshot":{"version":"20261020T151200Z","formatVersion":1},"budget":"ok","state":"ok","turnstileSiteKey":"1x00000000000000000000AA"}`; preflight from `https://evil.example` 403, from `http://localhost:5173` 204; `kill -TERM` gave `exit=0`.
- Baseline: lint (biome, 242 files; dependency check), typecheck, test (shared 270, state 259, cli 495, service 99, widget 1), build pass.
- Acceptance criteria: 1 in `config-startup.test.ts`; 2 and 3 in `health.test.ts` and `snapshot-load.test.ts`; 4, 5 and 6 in `snapshot-load.test.ts` (a read-only tree under `/tmp` as user `node`, spies on the open flags, writes and watches of `node:fs/promises` and `node:fs`); 7 in `cors.test.ts`; 8 and 9 in `pipeline.test.ts` (a 64 MiB chunked upload on a raw socket gets `413` with `Connection: close` and the socket closes before the upload ends; a declared 100 MiB `Content-Length` is answered before any body byte); 10 in `client-ip.test.ts`; 11 in `logging.test.ts`; shutdown in `shutdown.test.ts`.

### Follow-ups
- Task 25: the generic image's `CMD` still names `dist/index.js`; task 25 already plans `node packages/service/dist/main.js`.
- Task 15: fill `ipHash` in the request log from the per-IP key, supply the budget provider, and add the bearer-token and concurrency checks to the routes. Task 20: a streaming route must move `RequestState.releases` to the end of its stream.

### Review
The independent review approved with fixes and found no correctness bug. Four findings, all accepted and fixed. (1) Minor: the symbolic-link test now asserts that every recorded `open` call carries `O_NOFOLLOW` and that opening the link with the loader's flags fails with `ELOOP`; the previous path assertion could not fail. (2) Minor: S75 lists its twelve sub-questions as (a) to (l), each with its own default. (3) Nit: `docs/05` §10 lists `index` among the `SnapshotVersion` fields. (4) Nit: the `listen_failed` log line keeps the error code and no longer carries the port value. After the fixes, the container baseline passes again.
