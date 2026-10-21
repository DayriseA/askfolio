# 03 — Shared contracts and configuration schema
**Status:** todo
**Depends on:** 02, 02a
**Human required:** no
**Size:** L
## Goal
`@askfolio/shared` holds, once, every contract shared between packages except the snapshot formats: scope grammar, tiers, the error enum with HTTP statuses, API request and response schemas (health with its `state` field), SSE event schemas with an encoder and an incremental parser, the job-offer report schema with `renderReportText`, visitor-text normalisation, version constants, limit defaults, the Zod configuration schema for every `ASKFOLIO_*` variable read by the service and the CLI, and the Convex environment schema `convexEnvSchema`. Types are inferred from the schemas. Everything in the root entry also runs inside Convex (D22): no Node built-in, no `process.env` read at import time.
## Governing documents
- `docs/02-architecture.md` §6 (scope grammar), §12 (errors, SSE names, configuration rules)
- `docs/03-api-contract.md` §1 (conventions, normalisation, shared types), §2 (error table), §4.1-4.2 (session request/response, token claims), §6, §7, §8.2-8.3 (SSE payloads, ordering), §9 (health, including the required `state` field), §10 (limits)
- `docs/09-job-offer-analysis.md` §1 (offer normalisation), §5 (report schema), §6 (disclaimers), §4.5 (`renderReportText`)
- `docs/10-configuration-reference.md` (all tables; §2.7 state store and snapshot; §3 CLI; §4 Convex deployment environment; §7 validation rules)
- `docs/05-agent-runtime.md` §2.2 (provider options default per host), §8.3 (what runs inside Convex), §8.5 (degraded budget fraction)
- `docs/02-architecture.md` §3.4 (what `state` imports from shared runs inside Convex), §12 (core variables)
- `docs/decisions/D20-…`, `D22-convex-state-store.md`, `D23-degraded-mode-without-state-store.md`
- `docs/11-roadmap.md` §1.1
- `AGENTS.md` rule 11 (configuration; the narrow exception for code running inside Convex)
- `00-spec-feedback.md` S10, S13 (changed by D20/D22), S26, S27, S41
## Scope
### In
- `scope.ts`: `PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/`, `ScopeSchema`, `parseScope()` returning `{ kind: "profile" } | { kind: "all" } | { kind: "project", id }`, `formatScope()`.
- `tier.ts`: `TierSchema` (`public`, `private`, `summary-only`).
- `errors.ts`: `ErrorCodeSchema` with exactly the 14 codes; `ERROR_HTTP_STATUS` map (405 handled by callers for `invalid_request`); `ErrorBodySchema`.
- `api.ts`: `ConversationIdSchema` (`^c_[A-Za-z0-9_-]{22}$`), `TurnIdSchema`, `CreateSessionRequest/Response` (with `limits`), `ChatRequest`, `JobOfferTextRequest`, `HealthResponse` (`version`, `snapshot`, `budget`, `state: "ok" | "degraded"`, `turnstileSiteKey`), `SessionTokenPayload` (`v`, `sid`, `iat`, `exp`).
- `sse.ts`: `SSE_EVENT_NAMES`, payload schemas `ProgressEvent`, `DeltaEvent`, `MessageEvent`, `SourcesEvent` (max 50), `ResultEvent`, `ErrorEvent`, `DoneEvent`; `encodeSseEvent(name, payload)` producing `event: <name>\ndata: <one-line JSON>\n\n`; `SseParser` (incremental, handles split chunks, comment lines, CRLF) used later by the widget and `askfolio eval`.
- `job-offer.ts`: `Evidence`, `Requirement`, `JobOfferReportDraft`, `JobOfferReport` exactly as `docs/09` §5; `JOB_OFFER_DISCLAIMERS` (`en`, `fr`); `renderReportText(report)` (deterministic, headings and fields in widget order, disclaimer excluded).
- `text.ts`: `normaliseVisitorText()` (NFC, strip C0/C1 except `\n` `\t`, trim) and `normaliseOfferText()` (plus zero-width removal, space-run collapse, max two consecutive newlines); `codePointLength()`.
- `versions.ts`: `SUPPORTED_FORMAT_VERSIONS = [1]`, `SYSTEM_PROMPT_VERSION = "system-v1"`, `RUBRIC_VERSION = "rubric-v1"`, `JOB_OFFER_PROMPT_VERSION = "job-offer-v1"`, `CARD_PROMPT_VERSIONS` (`card-public@1`, `card-private@1`, `card-summary-only@1`).
- `limits.ts`: one exported default per limit variable of `docs/10` (single source of the numbers, including `ASKFOLIO_STATE_TIMEOUT_MS`, `ASKFOLIO_STATE_RETRY_MS`, `ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION` and `ASKFOLIO_LOG_RETENTION_DAYS`), plus named constants for the fixed values listed in S27 that still exist (0.05 USD reservation per in-flight turn, 5 s Siteverify timeout, `firstChunkMs`, `chunkMs`, 15 s keepalive, 45 s client stall) and the fixed retention values of `docs/05` §8.4 (24 h conversations and sessions, 2 days counters, 400 days ledger, 500 documents per retention batch, 500 rows per `exportPage`).
- `config.ts`: `parseServiceConfig(env)`, `parseCliConfig(env, command)` (S13 as changed by D20/D22: `ASKFOLIO_LLM_*` for `build` and `eval`, `ASKFOLIO_STATE_URL` and `ASKFOLIO_STATE_SECRET` for `log export`, optional `ASKFOLIO_PUBLIC_URL` for `push`; production rules apply to the service only), frozen results, `RedactedString` type whose `toString()`/`toJSON()` give `[redacted]`, warnings list (unknown `ASKFOLIO_*` names, test Turnstile keys in development, default prices with a non-OpenRouter base URL, empty `ASKFOLIO_STATE_URL` in development meaning in-memory state), errors list (one per invalid variable: name and rule, never the value); state store rules of `docs/10` §7 (`ASKFOLIO_STATE_URL` required and `https` in production; `ASKFOLIO_STATE_SECRET` required and at least 32 characters whenever the URL is set; the parsed config says whether the service uses Convex or memory); `defaultProviderOptions(baseUrl)`.
- `convex-env.ts`: `convexEnvSchema` (`docs/10` §4: `ASKFOLIO_STATE_SECRET` required, at least 32 characters; `ASKFOLIO_LOG_RETENTION_DAYS` integer 1-365, default 30) and `parseConvexEnv(env)`, sharing the rules and defaults of the service schema; free of Node built-ins, because `packages/state/convex/lib/env.ts` (task 04b) imports it inside the Convex runtime.
### Out (explicitly deferred to which task)
- `askfolio.yaml`, `lock.json`, `manifest.json`, `meta.json`, `push.json` schemas and snapshot validation: 04.
- Reading `process.env` and exiting: the service (11) and CLI (05) call the parsers.
- Judge-key-versus-snapshot rule: 11 (needs the snapshot).
- The `StateStore` interface and the Zod schemas of its records (in `@askfolio/shared`, S52): 04a. The Convex schema and functions: 04b.
## Deliverables
- `packages/shared/src/{scope,tier,errors,api,sse,job-offer,text,versions,limits,config,convex-env,index}.ts`
- `packages/shared/test/*.test.ts`
## Acceptance criteria
1. A test extracts every `` `ASKFOLIO_[A-Z0-9_]+` `` name from the tables of `docs/10-configuration-reference.md` §1-§3 and asserts set equality with the keys known to the config schemas (service plus CLI), and the names of the §4 table with the keys of `convexEnvSchema`. `ASKFOLIO_DATA_DIR`, `ASKFOLIO_SNAPSHOT_KEEP_VERSIONS` and `ASKFOLIO_SNAPSHOT_POLL_MS` are unknown (warning), `ASKFOLIO_SNAPSHOT_DIR` defaults to `/snapshot`.
2. A test asserts that `ErrorCodeSchema.options` equals the code column of `docs/03-api-contract.md` §2, and each HTTP status matches the table.
3. Every JSON example of `docs/03` (§4.1 request and response, §6 request, §7 text request, §9 health, every `data:` line of §8.4) parses with its schema; a test reads them from the document so a doc change is caught.
4. `parseScope` accepts `profile`, `all`, `project:a`, `project:` + 64-char id; rejects `project:`, `project:-a`, `project:A`, `project:a_b`, a 65-char id, `Project:a`.
5. `JobOfferReport` rejects `match: "strong"` with empty evidence and `match: "none"` with evidence; accepts the abbreviated report of `docs/03` §8.4.
6. `SseParser` reassembles events split at every byte offset of the §8.4 transcripts and ignores `: open` / `: keepalive`.
7. Config: an empty env with `ASKFOLIO_ENV=development` and `ASKFOLIO_LLM_API_KEY=x` parses with all documented defaults and selects the in-memory state store with a warning; with `ASKFOLIO_ENV=production` it fails listing `ASKFOLIO_SESSION_SECRET`, `ASKFOLIO_TURNSTILE_SECRET`, `ASKFOLIO_TURNSTILE_SITE_KEY`, `ASKFOLIO_ALLOWED_ORIGINS`, `ASKFOLIO_STATE_URL`; test Turnstile keys fail in production; a 31-char session secret fails; `http://` LLM base URL and `http://` state URL fail in production; `ASKFOLIO_STATE_URL` set without `ASKFOLIO_STATE_SECRET`, or with a 31-character secret, fails in every environment; `ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION=1.5` fails.
8. `ASKFOLIO_ALLOWED_ORIGINS` normalisation: `https://a.dev,https://b.dev:8443` passes; values with a path, query, trailing slash or `*` fail.
9. `ASKFOLIO_LLM_PROVIDER_OPTIONS`: arrays, scalars, invalid JSON and values over 4 KiB fail; when unset, `defaultProviderOptions("https://openrouter.ai/api/v1")` returns the documented object and any other host returns `{}`.
10. `JSON.stringify(config)` and `String(config.llmApiKey)` never contain the secret value.
11. `parseCliConfig(env, "log export")` succeeds without `ASKFOLIO_LLM_API_KEY` and fails without `ASKFOLIO_STATE_URL` or `ASKFOLIO_STATE_SECRET`; `parseCliConfig(env, "push")` needs neither; `parseCliConfig(env, "build")` requires `ASKFOLIO_LLM_API_KEY`.
12. `packages/shared` has no runtime dependency other than `zod` and imports no Node built-in from the root entry.
13. `parseConvexEnv({})` fails naming `ASKFOLIO_STATE_SECRET`; with a 32-character secret it returns `ASKFOLIO_LOG_RETENTION_DAYS = 30`; `0` and `366` fail; the error never contains the secret value.
## Verification
```bash
pnpm --filter @askfolio/shared test
pnpm --filter @askfolio/shared build
node -e "import('@askfolio/shared').then(m=>console.log(Object.keys(m).length>0))"   # run from packages/service
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```
## Notes for the implementer
- `zod@^4` (`docs/05` §2.1), pinned exactly in the lockfile.
- Production rules come from `docs/10` §7, which owns variables; `docs/03` §4.3 says the site key defaults to the test key everywhere: apply S10 (production requires real keys; test keys rejected in production).
- Development defaults (`docs/10` §7): Turnstile test keys; empty session secret replaced by a random value per process (the parser returns a flag so the service logs the warning); allowed origins default `http://localhost:5173`; empty `ASKFOLIO_STATE_URL` selects the in-memory state store for the whole life of the process, which is not degraded mode.
- Whether Convex answers is not a configuration check (`docs/10` §7): never make a network call from the parsers.
- `ASKFOLIO_STATE_SECRET` belongs to two schemas (service, `docs/10` §2.7; Convex, §4): define its rule once and reuse it, so the two cannot drift.
- `convexEnvSchema` runs inside Convex (task 04b): no `node:` import, no top-level side effect, and only `zod` (check that the Convex bundler accepts the installed Zod version when 04b deploys; record any issue as a follow-up).
- Numbers use coercion, must be finite and within the ranges of the tables; booleans accept only `true`/`false`; enums are case-sensitive.
- `JobOfferReportDraft.requirements.max(15)` stays as written in `docs/09` §5; the runtime cap is `ASKFOLIO_JOB_OFFER_MAX_REQUIREMENTS` (1-15).
- `ProjectRef` accepts the literal `profile` (S26): keep the schema as specified.
- Keep the root entry free of `node:` imports so the widget can import it; Node-only helpers go to `@askfolio/shared/node` in 04.
- If the session runs out, split `config.ts` and its tests into `03a`.
## Execution notes
