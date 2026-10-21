# 04b — Convex backend and `ConvexStateStore`
**Status:** todo
**Depends on:** 04a
**Human required:** no (uses R8, the development deployment, for the live check)
**Size:** L
## Goal
`packages/state/convex/` holds the Convex schema, the secret-gated functions of `docs/05-agent-runtime.md` §8.2-8.3, the internal retention job and its hourly cron, and the committed `_generated/` code; `ConvexStateStore` implements the `StateStore` interface of task 04a over a two-method caller, with the HTTP caller (`ConvexHttpClient`, timeout, secret) and the error classification that degraded mode relies on. Everything is tested with `convex-test`, including a missing or wrong secret for every public function and the shared conformance suite run through `ConvexStateStore`. One live deployment to the R8 development deployment proves that the functions bundle and run in the real Convex runtime.
## Governing documents
- `docs/05-agent-runtime.md` §8 (intro: `ConvexHttpClient`, timeout through a wrapped `fetch`, two-method caller, `toWellFormed()`), §8.1 (schema), §8.2 (operations and their Convex functions, `question_log.exportPage`), §8.3 (layout, access, environment, deployment, compatibility rule, tests), §8.4 (retention cron and batches), §8.5 (which failures switch: transport, timeout, deployment refusal, `state_unauthorized`)
- `docs/06-security-and-abuse.md` §7.1 (no anonymous function, constant-time comparison written by hand, no HTTP or public actions, enumeration test), §8 (secrets), §13 ("State store", "Input to the store")
- `docs/10-configuration-reference.md` §2.7, §4 (Convex environment variables, `convexEnvSchema`)
- `docs/02-architecture.md` §3.5, §11 (service ↔ state store boundary)
- `docs/decisions/D22-convex-state-store.md`
- `docs/11-roadmap.md` §1.3
- `AGENTS.md` rules 9, 11 (Convex exception), 17; "State store" and "Tests" bullets
- `00-spec-feedback.md` S50 (question-log columns, changed by D22), S52 (answered: interface and record schemas in `@askfolio/shared`, `now` from the caller), S54 (answered: the development deployment for verification steps)
## Scope
### In
- Dependencies of `@askfolio/state`: `convex` (runtime: `convex/server`, `convex/values`, `convex/browser`), pinned exactly; dev dependencies `convex-test` and the edge-runtime test environment it requires, pinned exactly. `convex.json` if the package layout needs one (functions directory `convex/`).
- `convex/schema.ts`: the tables, fields and indexes of `docs/05` §8.1, every enumeration as a `v.union` of `v.literal`.
- `convex/lib/guard.ts`: `serviceQuery` and `serviceMutation` wrappers that require a `secret` argument and compare it with the Convex environment variable by hand in constant time (length check, then XOR accumulated over every character); a missing or wrong secret, or a deployment without the variable, throws `ConvexError({ code: "state_unauthorized" })`.
- `convex/lib/env.ts`: the only reader of Convex environment variables, through `parseConvexEnv` of `@askfolio/shared` (task 03).
- Functions, each one mutation or query, reusing the pure rules of `src/rules/` (task 04a): `salts.daily`, `sessions.create`, `turns.admit`, `turns.finish`, `spend.record`, `spend.replayDegraded`, `spend.budget` (query), `question_log.observe`, `question_log.exportPage` (paginated query, at most 500 rows per page), `health.ping` (query). Arguments validated with `v` validators matching the Zod schemas of `@askfolio/shared` (task 04a); limits, budget, `reservedUsd` and `now` arrive as arguments (S52): functions use the passed `now` for windows, expiries and the ledger day, and the server time only in the retention cron.
- `convex/retention.ts` (`internalMutation`, batches of at most 500 documents per mutation, rescheduling itself with `ctx.scheduler.runAfter(0, …)` until nothing is left) and `convex/crons.ts` (`crons.hourly("retention", { minuteUTC: 7 }, internal.retention.run)`).
- `convex/_generated/`, produced by the Convex CLI and committed, so the service and the CLI type-check without code generation.
- `src/convex-store.ts`: `ConvexStateStore` over a caller `{ query(ref, args), mutation(ref, args) }`; `createHttpCaller({ url, timeoutMs, fetch? })` wrapping `ConvexHttpClient` with a `fetch` that applies `AbortSignal.timeout(timeoutMs)` around the injected `fetch` (the service passes `resilientFetch` later, task 14); the secret added to every call; every string argument made well formed; failures mapped to `StateUnavailableError` (connection error, HTTP 5xx, timeout, a refusal by the deployment itself such as a Free plan cap, `state_unauthorized`) or `StateFunctionError` (argument validation, handler error), never carrying the arguments.
- `src/question-log-columns.ts`: `QUESTION_LOG_COLUMNS`, the `question_log` fields in schema order (S50 as changed by D22), exported for `log export` (task 10a).
- `scripts/check-deps.mjs`: also scans `packages/state/convex/` (except `_generated/`) for imports, and fails on any `node:` import or `"use node"` directive there (code under `convex/` runs in the Convex runtime, D22).
- Tests (`convex-test`, Vitest): every function's behaviour; the conformance suite of 04a run against `ConvexStateStore` whose caller is the `convex-test` instance; enumeration of the public functions from the modules of `convex/` (loaded with `import.meta.glob`, not from the generated `api` proxy), each rejecting a missing and a wrong secret with `state_unauthorized`; no `convex/http.ts` and no action; retention batches and rescheduling over more than 500 documents; the cron registration; error mapping of the HTTP caller against a fake `fetch` (network error, HTTP 503, a timeout, a `state_unauthorized` error, a validator error).
- `scripts/dev/state-smoke.mjs`: reads `ASKFOLIO_STATE_URL` and `ASKFOLIO_STATE_SECRET` through `parseCliConfig(env, "log export")`, then runs against a real deployment, through `ConvexStateStore`: `ping`, `dailySalt`, `createSession`, `admitTurn`, `finishTurn` (one question-log row whose question is `state-smoke`), `budgetState`, one `question_log.exportPage`, and one call with a wrong secret expected to fail with `state_unauthorized`; prints one line per step, never a secret or an argument.
### Out (explicitly deferred to which task)
- Deploying to production and the deploy order in `push`: 10 (implementation), 20 (live).
- `log export`: 10a. Store selection in the service, degraded mode: 12, 12a.
## Deliverables
- `packages/state/convex/{schema,salts,sessions,turns,spend,question_log,health,retention,crons}.ts`, `packages/state/convex/lib/{guard,env}.ts`, `packages/state/convex/_generated/**`
- `packages/state/src/{convex-store,http-caller,question-log-columns}.ts`, exports in `packages/state/src/index.ts`
- `packages/state/test/convex/*.test.ts`, the conformance run against `ConvexStateStore`
- `scripts/dev/state-smoke.mjs`; update of `scripts/check-deps.mjs`
## Acceptance criteria
1. Every public function rejects a call without `secret` and with a wrong one (`state_unauthorized`), enumerated from the modules, not listed by hand; retention functions are internal; there is no HTTP action and no public action.
2. The conformance suite of 04a passes unchanged against `ConvexStateStore` over `convex-test`.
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
- S54 answer (supervisor arbitration, 2026-10-21): only verification steps deploy, and only to the development deployment with its development key; production gets functions only through `push` (task 20). Code generation: generate `_generated/` with `pnpm --filter @askfolio/state exec convex codegen`; if code generation needs a deployment, run it with the development deploy key exactly as the live command above (never the production key). `npx convex dev --once` with a development deploy key deploys to that deployment only (https://docs.convex.dev/cli/deploy-key-types). Never run `convex deploy` here: it targets production.
- Set `CONVEX_DEPLOY_KEY` only on the command that needs it, never in a file. If the Convex CLI writes `packages/state/.env.local`, it is ignored by `.env.*`; do not commit it and delete it after the run.
- Imports from `@askfolio/shared` and `src/rules/` are bundled into the Convex functions by the Convex CLI: if bundling a workspace package fails, record it and fix the build (for example an `exports` condition), never copy the rules into `convex/`.
- Compatibility rule (`docs/05` §8.3): from the first release on, schema and argument changes are additive. Nothing is released yet, so this task defines the first version freely.
- How a Free plan cap or a disabled deployment shows up in `ConvexHttpClient` is not documented in `docs/`: classify any error that is not a function's own `ConvexError`, argument-validation or handler error as `StateUnavailableError`, and record what the live smoke showed.
- The smoke rows stay in the development deployment until retention removes them (30 days for the question log); never point the smoke script at the production deployment.
- If the session runs out, split retention and crons (with criterion 4) into a follow-up task file inserted right after this one.
## Execution notes
