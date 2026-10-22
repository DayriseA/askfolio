# 06 — Convex backend and `ConvexStateStore`
**Status:** done
**Depends on:** 05
**Human required:** no (uses R8, the development deployment, for the live check)
**Size:** L
## Goal
`packages/state/convex/` holds the Convex schema, the secret-gated functions of `docs/05-agent-runtime.md` §8.2-8.3, the internal retention job and its hourly cron, and the committed `_generated/` code; `ConvexStateStore` implements the `StateStore` interface of task 05 over a two-method caller, with the HTTP caller (`ConvexHttpClient`, timeout, secret) and the error classification that degraded mode relies on. Everything is tested with `convex-test`, including a missing or wrong secret for every public function and the shared conformance suite run through `ConvexStateStore`. One live deployment to the R8 development deployment proves that the functions bundle and run in the real Convex runtime.
## Governing documents
- `docs/05-agent-runtime.md` §8 (intro: `ConvexHttpClient`, timeout through a wrapped `fetch`, two-method caller, `toWellFormed()`), §8.1 (schema), §8.2 (operations and their Convex functions, `question_log.exportPage`), §8.3 (layout, access, environment, deployment, compatibility rule, tests), §8.4 (retention cron and batches), §8.5 (which failures switch: transport, timeout, deployment refusal, `state_unauthorized`)
- `docs/06-security-and-abuse.md` §7.1 (no anonymous function, constant-time comparison written by hand, no HTTP or public actions, enumeration test), §8 (secrets), §13 ("State store", "Input to the store")
- `docs/10-configuration-reference.md` §2.7, §4 (Convex environment variables, `convexEnvSchema`)
- `docs/02-architecture.md` §3.5, §11 (service ↔ state store boundary)
- `docs/decisions/D19-convex-state-store.md`
- `docs/11-roadmap.md` §1.3
- `AGENTS.md` rules 9, 11 (Convex exception), 17; "State store" and "Tests" bullets
- `00-spec-feedback.md` S50 (question-log columns), S52 (answered: interface and record schemas in `@askfolio/shared`, `now` from the caller), S54 (answered: the development deployment for verification steps)
## Scope
### In
- Dependencies of `@askfolio/state`: `convex` (runtime: `convex/server`, `convex/values`, `convex/browser`), pinned exactly; dev dependencies `convex-test` and the edge-runtime test environment it requires, pinned exactly. `convex.json` if the package layout needs one (functions directory `convex/`).
- `convex/schema.ts`: the tables, fields and indexes of `docs/05` §8.1, every enumeration as a `v.union` of `v.literal`.
- `convex/lib/guard.ts`: `serviceQuery` and `serviceMutation` wrappers that require a `secret` argument and compare it with the Convex environment variable by hand in constant time (length check, then XOR accumulated over every character); a missing or wrong secret, or a deployment without the variable, throws `ConvexError({ code: "state_unauthorized" })`.
- `convex/lib/env.ts`: the only reader of Convex environment variables, through `parseConvexEnv` of `@askfolio/shared` (task 03).
- Functions, each one mutation or query, reusing the pure rules of `src/rules/` (task 05): `salts.daily`, `sessions.create`, `turns.admit`, `turns.finish`, `spend.record`, `spend.replayDegraded`, `spend.budget` (query), `question_log.observe`, `question_log.exportPage` (paginated query, at most 500 rows per page), `health.ping` (query). Arguments validated with `v` validators matching the Zod schemas of `@askfolio/shared` (task 05); limits, budget, `reservedUsd` and `now` arrive as arguments (S52): functions use the passed `now` for windows, expiries and the ledger day, and the server time only in the retention cron.
- `convex/retention.ts` (`internalMutation`, batches of at most 500 documents per mutation, rescheduling itself with `ctx.scheduler.runAfter(0, …)` until nothing is left) and `convex/crons.ts` (`crons.hourly("retention", { minuteUTC: 7 }, internal.retention.run)`).
- `convex/_generated/`, produced by the Convex CLI and committed, so the service and the CLI type-check without code generation.
- `src/convex-store.ts`: `ConvexStateStore` over a caller `{ query(ref, args), mutation(ref, args) }`; `createHttpCaller({ url, timeoutMs, fetch? })` wrapping `ConvexHttpClient` with a `fetch` that applies `AbortSignal.timeout(timeoutMs)` around the injected `fetch` (the service passes `resilientFetch` later, task 18); the secret added to every call; every string argument made well formed; failures mapped to `StateUnavailableError` (connection error, HTTP 5xx, timeout, a refusal by the deployment itself such as a Free plan cap, `state_unauthorized`) or `StateFunctionError` (argument validation, handler error), never carrying the arguments.
- `src/question-log-columns.ts`: `QUESTION_LOG_COLUMNS`, the `question_log` fields in schema order (S50), exported for `log export` (task 13).
- `scripts/check-deps.mjs`: also scans `packages/state/convex/` (except `_generated/`) for imports, and fails on any `node:` import or `"use node"` directive there (code under `convex/` runs in the Convex runtime, D19).
- Tests (`convex-test`, Vitest): every function's behaviour; the conformance suite of 05 run against `ConvexStateStore` whose caller is the `convex-test` instance; enumeration of the public functions from the modules of `convex/` (loaded with `import.meta.glob`, not from the generated `api` proxy), each rejecting a missing and a wrong secret with `state_unauthorized`; no `convex/http.ts` and no action; retention batches and rescheduling over more than 500 documents; the cron registration; error mapping of the HTTP caller against a fake `fetch` (network error, HTTP 503, a timeout, a `state_unauthorized` error, a validator error).
- `scripts/dev/state-smoke.mjs`: reads `ASKFOLIO_STATE_URL` and `ASKFOLIO_STATE_SECRET` through `parseCliConfig(env, "log export")`, then runs against a real deployment, through `ConvexStateStore`: `ping`, `dailySalt`, `createSession`, `admitTurn`, `finishTurn` (one question-log row whose question is `state-smoke`), `budgetState`, one `question_log.exportPage`, and one call with a wrong secret expected to fail with `state_unauthorized`; prints one line per step, never a secret or an argument.
### Out (explicitly deferred to which task)
- Deploying to production and the deploy order in `push`: 12 (implementation), 25 (live).
- `log export`: 13. Store selection in the service, degraded mode: 15, 16.
## Deliverables
- `packages/state/convex/{schema,salts,sessions,turns,spend,question_log,health,retention,crons}.ts`, `packages/state/convex/lib/{guard,env}.ts`, `packages/state/convex/_generated/**`
- `packages/state/src/{convex-store,http-caller,question-log-columns}.ts`, exports in `packages/state/src/index.ts`
- `packages/state/test/convex/*.test.ts`, the conformance run against `ConvexStateStore`
- `scripts/dev/state-smoke.mjs`; update of `scripts/check-deps.mjs`
## Acceptance criteria
1. Every public function rejects a call without `secret` and with a wrong one (`state_unauthorized`), enumerated from the modules, not listed by hand; retention functions are internal; there is no HTTP action and no public action.
2. The conformance suite of 05 passes unchanged against `ConvexStateStore` over `convex-test`.
3. `QUESTION_LOG_COLUMNS` equals the field order of the `question_log` table in `schema.ts` (test reads the schema object).
4. Retention over 1,200 expired documents of one table runs in three batches through the scheduler and leaves the documents at the threshold untouched; the cron is registered hourly at minute 7.
5. The HTTP caller maps a connection error, HTTP 5xx, a timeout and `state_unauthorized` to `StateUnavailableError`, and an argument-validation or handler error to `StateFunctionError`; neither error's message or properties contain the secret or an argument value.
6. `node scripts/check-deps.mjs` passes, and fails on a throwaway `import "node:crypto"` placed under `packages/state/convex/` (checked by hand, not committed).
7. `convex/_generated/` is committed and up to date: after the live deployment, `git diff --exit-code packages/state/convex/_generated` is clean.
8. Live (R8, development deployment): `convex dev --once` with the development deploy key succeeds, and `scripts/dev/state-smoke.mjs` against `BACKLOG_CONVEX_DEV_URL` with `BACKLOG_DEV_STATE_SECRET` passes every step, the wrong-secret step included.
9. No automated test performs a network request.
## Verification
```bash
node scripts/container.mjs -c 'pnpm install --frozen-lockfile && pnpm --filter @askfolio/state test && node scripts/check-deps.mjs'
# live, R8 development deployment (in the container; the key is set for this one command only):
node scripts/container.mjs -c 'set -a; . ./.env.backlog; set +a; CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_DEV_DEPLOY_KEY" pnpm --filter @askfolio/state exec convex dev --once'
git diff --exit-code packages/state/convex/_generated && echo generated-up-to-date              # on the host
node scripts/container.mjs -c 'pnpm build && set -a; . ./.env.backlog; set +a; ASKFOLIO_STATE_URL="$BACKLOG_CONVEX_DEV_URL" ASKFOLIO_STATE_SECRET="$BACKLOG_DEV_STATE_SECRET" node scripts/dev/state-smoke.mjs'
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
git status --porcelain | grep -E '\.env' && echo LEAK || echo clean                            # on the host
```
## Notes for the implementer
- Check every Convex API name against the installed `convex` and `convex-test` types and documentation (`ConvexHttpClient` options and errors, `ConvexError`, `cronJobs`, `ctx.scheduler.runAfter`, `convex-test` setup with `import.meta.glob`, its scheduled-function helpers); record deviations in execution notes.
- S54 answer (supervisor arbitration, 2026-10-21): only verification steps deploy, and only to the development deployment with its development key; production gets functions only through `push` (task 25). Code generation: generate `_generated/` with `pnpm --filter @askfolio/state exec convex codegen`; if code generation needs a deployment, run it with the development deploy key exactly as the live command above (never the production key). `npx convex dev --once` with a development deploy key deploys to that deployment only (https://docs.convex.dev/cli/deploy-key-types). Never run `convex deploy` here: it targets production.
- Set `CONVEX_DEPLOY_KEY` only on the command that needs it, never in a file. If the Convex CLI writes `packages/state/.env.local`, it is ignored by `.env.*`; do not commit it and delete it after the run.
- Imports from `@askfolio/shared` and `src/rules/` are bundled into the Convex functions by the Convex CLI: if bundling a workspace package fails, record it and fix the build (for example an `exports` condition), never copy the rules into `convex/`.
- Compatibility rule (`docs/05` §8.3): from the first release on, schema and argument changes are additive. Nothing is released yet, so this task defines the first version freely.
- How a Free plan cap or a disabled deployment shows up in `ConvexHttpClient` is not documented in `docs/`: classify any error that is not a function's own `ConvexError`, argument-validation or handler error as `StateUnavailableError`, and record what the live smoke showed.
- The smoke rows stay in the development deployment until retention removes them (30 days for the question log); never point the smoke script at the production deployment.
- If the session runs out, split retention and crons (with criterion 4) into a follow-up task file inserted right after this one.
## Execution notes

### What was done
- Dependencies of `@askfolio/state`, pinned exactly: `convex` 1.47.0; dev `convex-test` 0.0.62, `@edge-runtime/vm` 5.0.0, `zod` 4.6.7 (schema tests). Root dev dependency `@askfolio/state` (for `scripts/dev/state-smoke.mjs`). `pnpm-workspace.yaml` `allowBuilds: esbuild: false` (pnpm 12 refuses unapproved build scripts; esbuild's binary comes from its platform package). No `convex.json`: the default functions directory `convex/` fits.
- `convex/`: `schema.ts` (tables and indexes of docs/05 §8.1), `lib/validators.ts` (table fields, arguments, results; enumerations as unions of literals built from the shared constants), `lib/guard.ts` (`serviceQuery`, `serviceMutation`, hand-written constant-time `secretsEqual`, `functionError`), `lib/env.ts` (`parseConvexEnv`), `lib/parse.ts` (second Zod check inside the handlers), `lib/db.ts` (index lookups and writes around the rules), `salts.ts`, `sessions.ts`, `turns.ts`, `spend.ts`, `question_log.ts` (`observe`, `exportPage`), `health.ts`, `retention.ts` (internal, batches of 500, rescheduled with `runAfter(0)`, conversation sweep with a cursor), `crons.ts`, `tsconfig.json` (the Convex CLI's type check), committed `_generated/`. Every decision comes from `src/rules/` (one new helper there, `admissionRefusal`, now also used by `MemoryStateStore`).
- `src/`: `convex-functions.ts` (function references by name, `StateCaller`), `convex-errors.ts` (`classifyStateError`), `http-caller.ts` (`createHttpCaller`: one `ConvexHttpClient` per call, `fetch` bounded by `AbortSignal.timeout` for request and body, body buffered), `convex-store.ts` (`ConvexStateStore`, `exportQuestionLogPage`), `question-log-columns.ts`; `errors.ts` gains `STATE_UNAUTHORIZED`, `FUNCTION_ERROR_CODES` and the `exportQuestionLog` operation.
- `@askfolio/shared` exports its sources under the `convex` condition (the Convex bundler's), so `convex dev` bundles shared and zod 4 without a prior build. Confirmed live: zod 4 and everything `state` imports from `shared` bundle and run in the Convex runtime.
- `scripts/check-deps.mjs`: scans `packages/state/convex/` (except `_generated/`) and every file it reaches through relative imports for `node:*` or bare built-in imports and `"use node"`. `biome.json` ignores `_generated/`.
- Tests (`test/convex/*.test.ts` under `edge-runtime`, `test/http-caller.test.ts`): guard enumeration from `import.meta.glob` (minimal arguments generated from each function's exported validator; no secret, wrong secrets, invalid deployment environment; nothing written), the conformance suite through `ConvexStateStore` (harness as in the task 05 header), retention batches and sweep, cron, schema indexes, `QUESTION_LOG_COLUMNS`, `v` validators against the Zod schemas (JSON Schema comparison), handler re-checks, export pages, HTTP caller error mapping.
- Docs: `docs/05` §8.2 (`exportPage` shape), §8.3 (layout, optional `secret`, arguments and function errors), §8.4 (cron call with `{}`, sweep), §8.5 (Decision: what counts as a refusal and as a function failure); `docs/10` §4 (Decision: invalid Convex environment).

### Decisions and feedback items
- S50 default (`QUESTION_LOG_COLUMNS`), S52 answer (Zod schemas in shared, `now` from the caller; server time only in retention), S54 answer (codegen and `convex dev --once` with the development key only), S27 default (`RETENTION_BATCH_SIZE`, `QUESTION_LOG_EXPORT_PAGE_SIZE`), S48 default (session counters purged with the session), S60 default (placeholder sessions; `exhausted_at` cleared by hand in the dashboard, not refined) applied.
- S61 added, default applied: optional `secret`, handler-side Zod checks and `ConvexError` codes, invalid environment refuses everything, function failure versus refusal, `exportPage` shape.

### Deviations
- `crons.hourly(..., internal.retention.run, {})`: the installed types require the explicit empty arguments (docs/05 §8.4 updated).
- `secret` is optional in the validators (S61), so a call without it gets `state_unauthorized`.
- The race scenario passes trivially under convex-test (serialised calls); atomicity rests on one mutation per operation.

### Verification
- `pnpm install --frozen-lockfile && pnpm --filter @askfolio/state test && node scripts/check-deps.mjs`: 8 files, 256 tests passed; check passed.
- Live, R8 development deployment: `convex dev --once` with the development key: "Convex functions ready"; `git diff --exit-code packages/state/convex/_generated`: clean. `.env.local` and the `.gitignore` the CLI writes in `packages/state` deleted after each run.
- `state-smoke.mjs`: every step ok, wrong secret `state_unauthorized`. Extra live probes (not committed): a validator error, a missing field and a handler `not_found` come back as HTTP 200 with `status: "error"` (not 560): the first classification treated them as refusals, fixed before the commit; through `createHttpCaller` they map to `invalid_argument`, `invalid_argument`, `handler_error`, a Zod rule broken inside a handler to `invalid_argument`, a wrong or missing secret to `unauthorized`, an unknown deployment URL to `refused`, a 1 ms timeout to `timeout`; no error carried the secret. A Free plan cap could not be triggered: any non-success HTTP status other than a function failure is `refused`.
- Criterion 6 by hand: a throwaway `import { randomBytes } from "node:crypto"` and a `"use node"` file in `convex/`, and `import "crypto"` in `src/rules/keys.ts`, each made `check-deps` exit 1 (removed).
- Mutation spot checks: no guard call, a lenient length check, an inclusive retention bound: each fails the suites.
- Baseline in the container: lint (biome 123 files, dependency check), typecheck, test (shared 270, state 256, service, cli, widget 1 each), build: all pass. Host: `pnpm install --frozen-lockfile && pnpm lint` passed. `git status --porcelain | grep .env`: clean.

### Review
The independent review approved with fixes; the supervisor accepted all five findings, applied in one extra commit: (1) an unknown function reference in the HTTP caller throws `TypeError("unknown state function")` (a programming error), not a `StateFunctionError`; (2) the validator comparison of `test/convex/schema.test.ts` is tighter: a Zod `z.custom` string (the scope) must be a Convex `string`, `z.instanceof(Uint8Array)` must be `v.bytes()` (both marked through the `override` hook of `z.toJSONSchema`), union members pair by kind in any order, argument objects must be strict on both sides (a strict Zod result needs a strict Convex one), with tests of the comparison itself; (3) `@askfolio/shared` `files` is `["dist", "src"]`, so its `convex` condition never dangles in a packed package, and bundling still needs no build; (4) `docs/06` §7.1 states that argument validation runs before the guard (`ArgumentValidationError` without the secret, nothing secret exposed, no handler run); (5) `packages/state/.gitignore` is committed with `.env.local`: the Convex CLI finds the file ignored and no longer writes a `.gitignore`, and `.env.local` itself is ignored (deleted after each run). A fresh `convex dev --once` with the development key then left `git status --porcelain` empty. Baseline re-run in the container after the fixes: lint (123 files, dependency check), typecheck, test (shared 270, state 259, service, cli, widget 1 each), build: all pass.

### Follow-ups
- Task 12: `push` runs the Convex CLI from the workspace `@askfolio/state`, whose `files` lists only `dist` (`convex/` must ship if the package is ever installed outside the workspace, S39).
- Task 13: `exportQuestionLogPage(caller, secret, cursor)` and `QUESTION_LOG_COLUMNS` are exported; Convex returns document fields in its own key order, so the CSV must follow `QUESTION_LOG_COLUMNS`. `test/convex/harness.ts` shows the convex-test caller.
- Tasks 15, 16: `createHttpCaller({ url, timeoutMs, fetch })` takes `resilientFetch`; switch on `isStateUnavailableError`.
