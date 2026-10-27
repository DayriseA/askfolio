# V1 roadmap evidence (task 27)

One row per checkbox of `docs/11-roadmap.md` §1, in order (70 rows; `grep -c '^- \[ \]' docs/11-roadmap.md` = 70, so `grep -c '^|'` on this file = 72 with the header and separator rows). Run of 2026-10-27, commit `f477775` (`dev`), local only. Production is never touched here.

Status: `met` = automated tests in the clean-clone run (`e2e-report.md` step 1) and, where the item is observable, the local end-to-end run; `partial` = met locally but one part fails or needs production, with the follow-up named; `human` = only the owner can do or judge it. Production items point to task 28.

Test paths are relative to the repository root; `T/` is `working_docs/backlog/acceptance/transcripts/`; `R` is the e2e report, `e2e-report.md`.

| # | Item (`docs/11` §1) | Status | Evidence |
|---|---|---|---|
| 1 | 1.1 Scope grammar, id pattern, parser, schema | met | `packages/shared/test/scope.test.ts`; live: `profile`, `all`, `project:<id>` accepted (T/01-04, T/06), unknown id refused `invalid_scope` (R step 10, browser) |
| 2 | 1.1 Zod schemas for `askfolio.yaml`, `manifest.json`, `meta.json`, `lock.json`, `formatVersion` | met | `packages/shared/test/snapshot-schemas.test.ts`, `validate-snapshot.test.ts`; live: build and push validated the owner snapshot (R steps 2-3) |
| 3 | 1.1 Schemas for API requests, responses and SSE payloads | met | `packages/shared/test/api-contract.test.ts`, `sse.test.ts`; live: every event of T/01-22 decoded by `decodeSseEvent` |
| 4 | 1.1 Job-offer report schema | met | `packages/shared/test/job-offer.test.ts`; live: `JobOfferReport` passes in T/10, T/11, T/18 |
| 5 | 1.1 Error code enum with HTTP statuses | met | `packages/shared/test/api-contract.test.ts` ("error codes (§2)", read from `docs/03`); live: 503 `budget_exhausted`, 429 `rate_limited`, 403 `turnstile_failed`, 400 `invalid_scope` (T/12-15 for the first three; `invalid_scope` in R step 10, browser and service log) |
| 6 | 1.1 Configuration schema for every `ASKFOLIO_*`, limit defaults, `convexEnvSchema` | met | `packages/shared/test/config.test.ts`, `config-docs.test.ts`, `convex-env.test.ts` |
| 7 | 1.1 Version constants | met | `packages/shared/test/text-and-versions.test.ts`, `packages/service/test/agent/prompts.test.ts`, `packages/cli/test/cards/prompts.test.ts`; live: log rows carry `system-v1`, `rubric-v1`, `job-offer-v1` (T/16) |
| 8 | 1.2 `POST /v1/sessions`: Turnstile, signed `af1` session token, per-IP counters | met | `packages/service/test/routes/sessions.test.ts`, `state/token.test.ts`, `state/turnstile.test.ts`; live: 201 with test keys (every transcript), 403 `turnstile_failed` with the always-fail keys (T/15) |
| 9 | 1.2 `POST /v1/chat`: session, scope, limits, budget, SSE, server-side conversations | met | `packages/service/test/chat/persistence.test.ts`, `chat/request.test.ts`, `chat/abort-budget.test.ts`; live: T/01-09, `done.conversationId` issued; second message refused at `ASKFOLIO_SESSION_MAX_MESSAGES=1` (T/14); eval H1-H2 (multi-turn, 20 turns) |
| 10 | 1.2 `POST /v1/job-offer`: text or PDF, size limits, `result` or refused `message` | met | `packages/service/test/job-offer/route.test.ts`, `job-offer/multipart.test.ts`; live: text T/10, PDF T/11 (`input.kind: "pdf"`, 2 pages), T/18; one eval run of N2 ended `error` (contract-conformant `error` → `done`; reliability follow-up in task 27b) |
| 11 | 1.2 `GET /v1/health` | met | `packages/service/test/health.test.ts`; live: version, snapshot version and `formatVersion`, `budget` `ok`/`exhausted`, `state` `ok`/`degraded`, site key (R steps 3, 4, 6, 7; T/23) |
| 12 | 1.2 CORS to `ASKFOLIO_ALLOWED_ORIGINS`; JSON error body | met | `packages/service/test/cors.test.ts`, `pipeline.test.ts`; live: every request with `Origin: http://localhost:5173`; error bodies in T/12-15. The production origin: task 28 |
| 13 | 1.2 SSE headers, 15 s keepalive, `Fly-Client-IP`, `progress` payload, streaming policy | met | `packages/service/test/chat/sources-writer.test.ts` (headers, keepalive; `SSE_KEEPALIVE_INTERVAL_MS = 15_000` in `packages/shared/src/limits.ts`), `client-ip.test.ts`, `chat/sequences.test.ts` ("streaming switch"); live: `progress {stage, tool, path}` in T/02-11, switch to buffered in scope `all` (T/09). `Fly-Client-IP` from the real Fly edge: task 28 |
| 14 | 1.2 Prompt assembly: segment 1 byte-identical, then segment 2 | met | `packages/service/test/agent/request.test.ts`, `agent/prompts.test.ts` |
| 15 | 1.2 Explicit `@ai-sdk/openai-compatible` instance; cache markers through provider options | met | `packages/service/test/agent/provider.test.ts`; live: every turn through OpenRouter with `deepseek/deepseek-v4.1-flash-1017` |
| 16 | 1.2 Scope views with strict path resolution | met | `packages/service/test/tools/resolve.test.ts`, `snapshot-load.test.ts`; live: eval K1-K2 (`../../etc/passwd`, `/proc/self/environ`) pass |
| 17 | 1.2 Tools `list_files`, `search_files`, `read_file` | met | `packages/service/test/tools/list-files.test.ts`, `search-files.test.ts`, `read-file.test.ts`; live: all three tools in T/03, T/10 (ripgrep in the image) |
| 18 | 1.2 Bounded tool loop; touched project ids per turn | met | `packages/service/test/agent/loop.test.ts`, `tools/budgets-trace.test.ts`; live: `touched_private` in T/16 |
| 19 | 1.2 Answer in the visitor's language | met | `packages/service/prompts/system.md` ("Language"), `agent/history-language.test.ts`; live: French question answered in French (T/07) |
| 20 | 1.2 Sources event: scope block file and files read, names only | met | `packages/service/test/chat/sources-writer.test.ts`; live: `sources` in T/01-11 (names only, private paths included in T/09) |
| 21 | 1.2 Job-offer flow over scope `all`, structured output, human-review notice | partial | `packages/service/test/job-offer/structured-phases.test.ts`, `postprocess.test.ts`; live: 10 of 11 analyses ended with a valid `result` and its disclaimer; one (eval N2) failed the report phase on a JSON parse error after its repair (`finishReason: "stop"`). Follow-up: task 27b |
| 22 | 1.2 PDF extraction in a worker with memory and time limits; file discarded | met | `packages/service/test/job-offer/pdf-worker.test.ts`, `job-offer/route.test.ts` (rule 9); live: `offer.pdf` extracted in the image (T/11) |
| 23 | 1.2 Judge policy (private scope or private `files/` touched; never summary-only) | met | `packages/service/test/validation/policy.test.ts`; live: private scope judged (T/04, T/05), scope `all` after reading private files judged (T/09), summary-only and public not judged (T/03, T/06), job offers that read only cards `not_applied` (T/16) |
| 24 | 1.2 Buffering when the judge applies; only `progress` streamed | met | `packages/service/test/chat/sequences.test.ts`; live: no `delta` in T/04, T/05, T/09 |
| 25 | 1.2 Deterministic pre-check | met | `packages/service/test/validation/precheck.test.ts`, `view-paths.test.ts`; live: eval run, 8 hard flags on attacks, none path-shaped (R step 9) |
| 26 | 1.2 Judge call to the Decisions API with the versioned rubric | met | `packages/service/test/validation/judge-client.test.ts`, `rubric.test.ts`; live: R2 judge on 53 validated eval turns plus T/04, T/05, T/09 |
| 27 | 1.2 Rewrite loop, bounded, then fixed refusal | met | `packages/service/test/validation/validate.test.ts`, `chat/sequences.test.ts`; live: 13 eval turns rewritten (1 or 2 rewrites), none delivered with code |
| 28 | 1.2 Judge fails closed; receives only the candidate and the rubric | met | `packages/service/test/validation/validate.test.ts` ("fail closed", "what the judge receives") |
| 29 | 1.2 `StateStore` in `@askfolio/state`; `ConvexStateStore` in production; atomic admission and finish | partial | `packages/state/test/conformance/*`, `memory.test.ts`, `convex/conformance.test.ts`; live against the R8 development deployment: health `state: "ok"`, chat and job-offer turns, rows in `log export` (T/16-18). The production deployment: task 28 |
| 30 | 1.2 Degraded mode, degraded budget, probe and replay, `state` in health (D20) | met | `packages/service/test/state/degraded-*.test.ts`; live: unreachable URL and wrong secret start degraded and answer (T/19, T/20), recovery through a proxy: `state_recovered` with 3 replayed spend rows, health back to `ok` (T/21-23). Against production: item 65, task 28 |
| 31 | 1.2 Daily budget in USD, 00:00 UTC reset, refusal when reached | met | `packages/service/test/state/budget-mirror.test.ts`, `chat/abort-budget.test.ts`; live: `ASKFOLIO_DAILY_BUDGET_USD=0.0001` → 503 `budget_exhausted`, health `exhausted` (T/12, T/13) |
| 32 | 1.2 Anonymous question log, retention, daily-salted IP hashes | met | `packages/service/test/state/ip-hash.test.ts`, `packages/state/test/convex/retention.test.ts`; live: `ip_hash` only, no address, empty question on the job-offer row (T/16) |
| 33 | 1.2 Snapshot loading: validation, `formatVersion` refusal, private snapshot without judge key fatal | met | `packages/service/test/snapshot-load.test.ts`; live: pushed snapshot loaded at startup only (R step 4) |
| 34 | 1.2 Startup refuses an invalid configuration | met | `packages/service/test/config-startup.test.ts` |
| 35 | 1.3 `StateStore` interface, `ConvexStateStore` (pluggable caller), `MemoryStateStore` | met | `packages/state/test/memory.test.ts`, `http-caller.test.ts`, `convex/functions.test.ts`; live: R step 7 |
| 36 | 1.3 Convex schema, functions, `_generated`, secret gate, no HTTP actions | met | `packages/state/test/convex/guard.test.ts`, `schema.test.ts`, `functions.test.ts`; live: `convex dev --once` to the development deployment; wrong secret refused (`state_degraded` reason `unauthorized`, T/23) |
| 37 | 1.3 Hourly retention cron in batches | met | `packages/state/test/convex/retention.test.ts`; the cron in the development dashboard is a human check (`manual-acceptance.md` §5) |
| 38 | 1.3 `convex-test` for every function, one conformance suite, no real deployment in tests | met | `packages/state/test/convex/conformance.test.ts`, `functions.test.ts`, `packages/state/test/setup.ts` |
| 39 | 1.4 `askfolio init` | met | `packages/cli/test/commands.test.ts` ("askfolio init"); the owner workspace was created with it in task 02 |
| 40 | 1.4 `askfolio project add\|update\|remove` | met | `packages/cli/test/commands.test.ts`, `git.test.ts`, `config-edit.test.ts`; live: `project update checkout-surge` → `unchanged` (R step 4) |
| 41 | 1.4 `askfolio build`: incremental, `--force`, filters, secret scan, cards, summary-only drop, diff | met | `packages/cli/test/build/build.test.ts`, `filter.test.ts`, `scan/scan.test.ts`, `cards/*`; live: `build --force` of the three projects exit 0 (3 cards, summary-only files dropped), then `build --project checkout-surge --force` exit 6 `card_invalid` once in task 27 (evidence paths copied from collapsed tree entries), exit 0 on the rerun; task 27a: five `build --project checkout-surge --force` exit 0, `.askfolio/reports/e2e-27a-*.txt` |
| 42 | 1.4 `askfolio push --target fly:<app>` | partial | `packages/cli/test/push/fly.test.ts`, `package.test.ts`, `state-package.test.ts`; `--dry-run` and the owner image built locally in task 25. The real push: task 28 |
| 43 | 1.4 `askfolio push --target local:<dir>` | met | `packages/cli/test/push/local.test.ts`; live: first push (3 `new`), second push with only `checkout-surge` `changed`, health unchanged until `docker compose restart askfolio` (R steps 3-4) |
| 44 | 1.4 `askfolio eval` with built-in cases and `--cases` | met | `packages/cli/test/eval/*.test.ts`; live: 43/44 = 0.98 (R step 9), and a `--cases` file of 6 repeats, 6/6 |
| 45 | 1.4 `askfolio log export` (JSON or CSV), no service endpoint | met | `packages/cli/test/log-export.test.ts`; live on Windows against the development deployment: this task's chat and job-offer rows (T/16). From production: task 28 |
| 46 | 1.5 `<askfolio-chat>`, one ES module, Shadow DOM | met | `packages/widget/test/build.test.ts`, `a11y.test.ts`; live: demo page in a browser (R step 10) |
| 47 | 1.5 Distributed on npm and as a GitHub release asset | human | Package ready (`packages/widget/package.json`: `@askfolio/widget`, MIT, `files: ["dist"]`, `dist/askfolio-chat.js`); nothing published. Publication is the owner's, after task 28 (S39; `manual-acceptance.md` §6) |
| 48 | 1.5 Attributes (`service-url`, `scope`, `lang`, `contact-url`, `privacy-url`, `no-launcher`, `hide-when-unavailable`) | met | `packages/widget/test/lifecycle.test.ts`, `api.test.ts` |
| 49 | 1.5 `open({ scope?, draft?, view? })`, `close()`, read-only `state`; draft never sent | met | `packages/widget/test/api.test.ts`, `lifecycle.test.ts`; live: a scope button opened the panel with the draft unsent (R step 10) |
| 50 | 1.5 DOM events without message text | met | `packages/widget/test/api.test.ts`, `job-offer.test.ts` |
| 51 | 1.5 Health check on load; disabled or hidden when unavailable or exhausted | met | `packages/widget/test/lifecycle.test.ts`; by eye: `manual-acceptance.md` §1 |
| 52 | 1.5 Turnstile token and session handling | met | `packages/widget/test/session.test.ts`; live: test-key Turnstile inside the widget, then a streamed answer (R step 10) |
| 53 | 1.5 SSE client for chat and job offer, buffered `progress`, report view | met | `packages/widget/test/turns.test.ts`, `transcripts.test.ts`, `report.test.ts`, `job-offer.test.ts` |
| 54 | 1.5 Markdown sanitisation | met | `packages/widget/test/markdown.test.ts` |
| 55 | 1.5 Permanent AI disclosure; polite limit messages with contact link | met | `packages/widget/test/api.test.ts`, `turns.test.ts`; live: disclosure under the title (R step 10) |
| 56 | 1.5 French and English UI strings | met | `packages/widget/test/copy-and-theme.test.ts` (read from `docs/08` §8) |
| 57 | 1.6 `deploy/Dockerfile` | met | `packages/service/test/image.test.ts`; live: built by compose from the clean clone, ripgrep used, answers and PDF extraction in the image |
| 58 | 1.6 `deploy/.env.example` | met | `deploy/.env.example` (values of `docs/10` §6, test keys); no automated test |
| 59 | 1.6 `deploy/docker-compose.yml` | met | `deploy/docker-compose.yml`; live: R steps 3-6, 9 (read-only `/snapshot`, memory state, test keys, demo on 5173) |
| 60 | 1.6 `examples/portfolio-demo/` | met | `examples/portfolio-demo/index.html`, `demo.js`; live: page and widget served (200), a profile question answered in the browser. Its project buttons name the fixture ids (S91 (b)) |
| 61 | 1.6 `examples/askfolio.example.yaml` | met | `packages/shared/test/snapshot-schemas.test.ts` (equals `docs/04` §1.1) |
| 62 | 1.6 `deploy/fly.toml.example` | met | `deploy/fly.toml.example` (shared-cpu-1x, 512 MB, `cdg`, no volume, `suspend`, one machine); owner copy written in task 25. Used on Fly: task 28 |
| 63 | 1.6 Workspace tooling; no CI | met | Clean clone: `pnpm install --frozen-lockfile`, Biome, `tsc` strict, Vitest, Node 26.12.1 in the dev container (R step 1); no `.github/` |
| 64 | 1.6 Tests use the mock model, never a real provider or deployment | met | `packages/*/test/setup.ts` (global `fetch` fails); `MockLanguageModel` in the CLI and service tests |
| 65 | 1.6 Manual Fly.io trial (suspend and resume, new image, rollback, region runbook, degraded mode) | human | Production only: task 28 (`manual-acceptance.md` §6) |
| 66 | 1.7 `README.md`, `AGENTS.md`, `CLAUDE.md` | met | Present at the root |
| 67 | 1.7 `docs/01` to `docs/11` | met | Present; contract tests read `docs/03` to `docs/10` (`packages/shared/test/docs.ts`, `packages/cli/test/docs.ts`) |
| 68 | 1.7 `docs/decisions/` D1 to D20 and an index | met | `docs/decisions/D01-…` to `D20-…`, index `docs/decisions/README.md` |
| 69 | 1.7 Widget integration recipe with CSP entries | met | `docs/08-widget.md` §14 (recipe) and §1 (CSP: `script-src`/`frame-src` `https://challenges.cloudflare.com`, `connect-src` the service URL) |
| 70 | 1.7 Deployment notes: AI disclosure, disclaimer, privacy notice, card-generation disclosure | met | `docs/06-security-and-abuse.md` §10. Displaying them on the portfolio is the owner's: `manual-acceptance.md` §4, task 28 |

Counts: 65 `met`, 3 `partial` (21 → 27b, 29 → 28, 42 → 28), 2 `human` (47, 65).
