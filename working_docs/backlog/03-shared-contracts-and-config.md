# 03 — Shared contracts and configuration schema
**Status:** todo
**Depends on:** 02, 02a
**Human required:** no
**Size:** L
## Goal
`@askfolio/shared` holds, once, every contract shared between packages except the snapshot formats: scope grammar, tiers, the error enum with HTTP statuses, API request and response schemas, SSE event schemas with an encoder and an incremental parser, the job-offer report schema with `renderReportText`, visitor-text normalisation, version constants, limit defaults, and the Zod configuration schema for every `ASKFOLIO_*` variable. Types are inferred from the schemas.
## Governing documents
- `docs/02-architecture.md` §6 (scope grammar), §12 (errors, SSE names, configuration rules)
- `docs/03-api-contract.md` §1 (conventions, normalisation, shared types), §2 (error table), §4.1-4.2 (session request/response, token claims), §6, §7, §8.2-8.3 (SSE payloads, ordering), §9 (health), §10 (limits)
- `docs/09-job-offer-analysis.md` §1 (offer normalisation), §5 (report schema), §6 (disclaimers), §4.5 (`renderReportText`)
- `docs/10-configuration-reference.md` (all tables, §6 validation rules)
- `docs/05-agent-runtime.md` §2.2 (provider options default per host)
- `docs/11-roadmap.md` §1.1
- `00-spec-feedback.md` S10, S13, S26, S27, S41
## Scope
### In
- `scope.ts`: `PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/`, `ScopeSchema`, `parseScope()` returning `{ kind: "profile" } | { kind: "all" } | { kind: "project", id }`, `formatScope()`.
- `tier.ts`: `TierSchema` (`public`, `private`, `summary-only`).
- `errors.ts`: `ErrorCodeSchema` with exactly the 14 codes; `ERROR_HTTP_STATUS` map (405 handled by callers for `invalid_request`); `ErrorBodySchema`.
- `api.ts`: `ConversationIdSchema` (`^c_[A-Za-z0-9_-]{22}$`), `TurnIdSchema`, `CreateSessionRequest/Response` (with `limits`), `ChatRequest`, `JobOfferTextRequest`, `HealthResponse`, `SessionTokenPayload` (`v`, `sid`, `iat`, `exp`).
- `sse.ts`: `SSE_EVENT_NAMES`, payload schemas `ProgressEvent`, `DeltaEvent`, `MessageEvent`, `SourcesEvent` (max 50), `ResultEvent`, `ErrorEvent`, `DoneEvent`; `encodeSseEvent(name, payload)` producing `event: <name>\ndata: <one-line JSON>\n\n`; `SseParser` (incremental, handles split chunks, comment lines, CRLF) used later by the widget and `askfolio eval`.
- `job-offer.ts`: `Evidence`, `Requirement`, `JobOfferReportDraft`, `JobOfferReport` exactly as `docs/09` §5; `JOB_OFFER_DISCLAIMERS` (`en`, `fr`); `renderReportText(report)` (deterministic, headings and fields in widget order, disclaimer excluded).
- `text.ts`: `normaliseVisitorText()` (NFC, strip C0/C1 except `\n` `\t`, trim) and `normaliseOfferText()` (plus zero-width removal, space-run collapse, max two consecutive newlines); `codePointLength()`.
- `versions.ts`: `SUPPORTED_FORMAT_VERSIONS = [1]`, `SYSTEM_PROMPT_VERSION = "system-v1"`, `RUBRIC_VERSION = "rubric-v1"`, `JOB_OFFER_PROMPT_VERSION = "job-offer-v1"`, `CARD_PROMPT_VERSIONS` (`card-public@1`, `card-private@1`, `card-summary-only@1`).
- `limits.ts`: one exported default per limit variable of `docs/10` (single source of the numbers), plus named constants for the fixed values listed in S27.
- `config.ts`: `parseServiceConfig(env)`, `parseCliConfig(env, command)` (S13), frozen results, `RedactedString` type whose `toString()`/`toJSON()` give `[redacted]`, warnings list (unknown `ASKFOLIO_*` names, test Turnstile keys in development, default prices with a non-OpenRouter base URL), errors list (one per invalid variable: name and rule, never the value); `defaultProviderOptions(baseUrl)`.
### Out (explicitly deferred to which task)
- `askfolio.yaml`, `lock.json`, `manifest.json`, `meta.json`, `push.json` schemas and snapshot validation: 04.
- Reading `process.env` and exiting: the service (11) and CLI (05) call the parsers.
- Judge-key-versus-snapshot rule: 11 (needs the snapshot).
## Deliverables
- `packages/shared/src/{scope,tier,errors,api,sse,job-offer,text,versions,limits,config,index}.ts`
- `packages/shared/test/*.test.ts`
## Acceptance criteria
1. A test extracts every `` `ASKFOLIO_[A-Z0-9_]+` `` name from the tables of `docs/10-configuration-reference.md` §1-§3 and asserts set equality with the keys known to the config schemas (service plus CLI).
2. A test asserts that `ErrorCodeSchema.options` equals the code column of `docs/03-api-contract.md` §2, and each HTTP status matches the table.
3. Every JSON example of `docs/03` (§4.1 request and response, §6 request, §7 text request, §9 health, every `data:` line of §8.4) parses with its schema; a test reads them from the document so a doc change is caught.
4. `parseScope` accepts `profile`, `all`, `project:a`, `project:` + 64-char id; rejects `project:`, `project:-a`, `project:A`, `project:a_b`, a 65-char id, `Project:a`.
5. `JobOfferReport` rejects `match: "strong"` with empty evidence and `match: "none"` with evidence; accepts the abbreviated report of `docs/03` §8.4.
6. `SseParser` reassembles events split at every byte offset of the §8.4 transcripts and ignores `: open` / `: keepalive`.
7. Config: an empty env with `ASKFOLIO_ENV=development` and `ASKFOLIO_LLM_API_KEY=x` parses with all documented defaults; with `ASKFOLIO_ENV=production` it fails listing `ASKFOLIO_SESSION_SECRET`, `ASKFOLIO_TURNSTILE_SECRET`, `ASKFOLIO_TURNSTILE_SITE_KEY`, `ASKFOLIO_ALLOWED_ORIGINS`; test Turnstile keys fail in production; a 31-char session secret fails; `http://` LLM base URL fails in production.
8. `ASKFOLIO_ALLOWED_ORIGINS` normalisation: `https://a.dev,https://b.dev:8443` passes; values with a path, query, trailing slash or `*` fail.
9. `ASKFOLIO_LLM_PROVIDER_OPTIONS`: arrays, scalars, invalid JSON and values over 4 KiB fail; when unset, `defaultProviderOptions("https://openrouter.ai/api/v1")` returns the documented object and any other host returns `{}`.
10. `JSON.stringify(config)` and `String(config.llmApiKey)` never contain the secret value.
11. `parseCliConfig(env, "snapshot apply")` succeeds without `ASKFOLIO_LLM_API_KEY`; `parseCliConfig(env, "build")` requires it.
12. `packages/shared` has no runtime dependency other than `zod` and imports no Node built-in from the root entry.
## Verification
```bash
pnpm --filter @askfolio/shared test
pnpm --filter @askfolio/shared build
node -e "import('@askfolio/shared').then(m=>console.log(Object.keys(m).length>0))"   # run from packages/service
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```
## Notes for the implementer
- `zod@^4` (`docs/05` §2.1), pinned exactly in the lockfile.
- Production rules come from `docs/10` §6, which owns variables; `docs/03` §4.3 says the site key defaults to the test key everywhere: apply S10 (production requires real keys; test keys rejected in production).
- Development defaults (`docs/10` §6): Turnstile test keys; empty session secret replaced by a random value per process (the parser returns a flag so the service logs the warning); allowed origins default `http://localhost:5173`.
- Numbers use coercion, must be finite and within the ranges of the tables; booleans accept only `true`/`false`; enums are case-sensitive.
- `JobOfferReportDraft.requirements.max(15)` stays as written in `docs/09` §5; the runtime cap is `ASKFOLIO_JOB_OFFER_MAX_REQUIREMENTS` (1-15).
- `ProjectRef` accepts the literal `profile` (S26): keep the schema as specified.
- Keep the root entry free of `node:` imports so the widget can import it; Node-only helpers go to `@askfolio/shared/node` in 04.
- If the session runs out, split `config.ts` and its tests into `03a`.
## Execution notes
