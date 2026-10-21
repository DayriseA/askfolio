# 12a — Degraded mode: store switch, counter cache, degraded budget, recovery
**Status:** todo
**Depends on:** 12
**Human required:** no (uses R8, the development deployment, for one live check)
**Size:** M
## Goal
When Convex is out of reach or refuses the service as a whole, the service keeps answering from its in-process `MemoryStateStore` under a reduced daily budget, without ever making a counter more permissive, reports `state: "degraded"` in health and logs, probes Convex in the background, replays what it recorded in memory and switches back as soon as a probe succeeds (D23, `docs/05-agent-runtime.md` §8.5). An error that visitor input could provoke never switches.
## Governing documents
- `docs/05-agent-runtime.md` §8.5 (switch, what keeps working, counters never more permissive, what does not, degraded budget, recovery), §8.2 (`replayDegraded`, `recordSpend`, `ping`), §9.2 (budget check in degraded mode)
- `docs/03-api-contract.md` §4.2 (session record created on first use), §9 (`state` field)
- `docs/06-security-and-abuse.md` §4.2 (degraded-mode ceilings), §8 (secret rotation passes through degraded mode), §11 ("State store unreachable"), §13 ("Degraded mode" and "Input to the store" bullets)
- `docs/10-configuration-reference.md` §2.7 (`ASKFOLIO_STATE_TIMEOUT_MS`, `ASKFOLIO_STATE_RETRY_MS`, `ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION`), §5 (degraded budget note)
- `docs/decisions/D23-degraded-mode-without-state-store.md`
- `AGENTS.md` rule 12 (a state store outage lowers the budget, never lifts it)
## Scope
### In
- The holder of task 12 becomes a switching store (`src/state/degraded.ts`): a `ConvexStateStore` call that throws `StateUnavailableError` (transport failure, HTTP 5xx, timeout past `ASKFOLIO_STATE_TIMEOUT_MS`, a refusal by the deployment, `state_unauthorized`) moves the single reference to the process's `MemoryStateStore`, retries the failed operation once there, logs `state_degraded` at `error` (error class only, never arguments), and flips the health `state` provider to `"degraded"`. A `StateFunctionError` never switches: the caller gets it (the route answers `internal_error`); when it comes from `turns.finish`, the turn's ledger rows are retried alone with `recordSpend` (on Convex, or on memory if that call switches), so spend is never lost.
- Counter cache: the last counter values and revocations returned by Convex for the current windows (every admission returns its counters after the increment), pruned when a window expires; on a switch the memory store starts from them (task 04a constructor option). A process that starts while Convex is unreachable starts degraded with an empty cache.
- Degraded budget, per UTC day: `min(ASKFOLIO_DAILY_BUDGET_USD × ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION, ASKFOLIO_DAILY_BUDGET_USD − T)`, `T` the last `total_usd` of that day seen from Convex (the fraction alone when none was seen), passed as the budget argument of every memory admission; health `budget: "exhausted"` when it is reached.
- Recovery: every `ASKFOLIO_STATE_RETRY_MS`, `ping` on Convex (timer `unref`); when a probe succeeds and no turn is in flight on the memory store, one `replayDegraded` with `exportForReplay()` of the memory store, then the reference moves back to Convex, the memory store is replaced by a fresh one, `state_recovered` is logged and health reports `"ok"`; a failed replay stays degraded until the next probe. Turns admitted on one side finish on the same side (each turn keeps the store it was admitted on).
- Startup: a failed `budgetState` read (task 12) starts the service degraded.
- In-flight tracking per store, used by recovery and by `reservedUsd`.
### Out (explicitly deferred to which task)
- Using admission and end-of-turn writes in chat and job-offer routes: 16, 17 (they call the holder; this task makes the holder switch).
- The manual degraded-mode trial against production: task 22 checklist (`docs/11` §1.6).
## Deliverables
- `packages/service/src/state/{degraded,counter-cache,degraded-budget,recovery}.ts`, updates to `holder.ts`, `health.ts`
- `packages/service/test/state/degraded*.test.ts`, using `ConvexStateStore` over the `convex-test` caller wrapped in a fault-injecting caller (connection error, HTTP 503, timeout, `state_unauthorized`, validator error), and a fake clock
## Acceptance criteria
1. A transport failure, a timeout and `state_unauthorized` each switch to memory, and the request that hit the failure still succeeds; health reports `state: "degraded"`; the log line carries the error class and no argument.
2. A validator or handler error from `turns.admit` yields `internal_error` without switching; from `turns.finish`, the ledger rows still reach `spend.record`.
3. Counters never get more permissive: a session one message under its quota before the switch is refused after one more message in degraded mode; recovery raises the Convex counters to the memory values and replays revocations.
4. The degraded budget refuses past `fraction × budget` and past `budget − T` when that is smaller (fake clock, seeded spend); health reports `budget: "exhausted"` then.
5. Recovery replays the memory ledger rows (the day's Convex total includes them), switches back, clears memory and logs `state_recovered`; it waits while a turn is in flight on memory; a failing replay stays degraded and retries at the next probe.
6. A service started with an unreachable state URL starts degraded and answers `POST /v1/sessions` with `201`.
7. Through the holder, admitting a turn of a conversation started before the switch returns `not_found` in degraded mode (the route maps it to `404` in task 16, which the widget handles, `docs/08` §5); a valid token's session gets a record on first use in memory.
8. Live (R8, development deployment): a service pointed at an unreachable URL reports `state: "degraded"` and creates a session; the same service pointed at the development deployment reports `state: "ok"`.
## Verification
```bash
pnpm --filter @askfolio/service test -- state
pnpm build
snap=$(mktemp -d) && node scripts/dev/make-fixture-snapshot.mjs "$snap"
ASKFOLIO_ENV=development ASKFOLIO_LLM_API_KEY=dummy ASKFOLIO_SNAPSHOT_DIR="$snap" ASKFOLIO_STATE_URL=http://127.0.0.1:9 ASKFOLIO_STATE_SECRET=unreachable-store-secret-0123456789abcdef ASKFOLIO_STATE_TIMEOUT_MS=500 node packages/service/dist/main.js & pid=$!
sleep 3; curl -s localhost:8787/v1/health                                                        # state "degraded"
curl -s -X POST localhost:8787/v1/sessions -H "Origin: http://localhost:5173" -H "Content-Type: application/json" -d '{"turnstileToken":"XXXX.DUMMY.TOKEN.XXXX"}'   # 201
kill -TERM $pid; wait $pid
set -a; . ./.env.backlog; set +a
ASKFOLIO_ENV=development ASKFOLIO_LLM_API_KEY=dummy ASKFOLIO_SNAPSHOT_DIR="$snap" ASKFOLIO_STATE_URL="$BACKLOG_CONVEX_DEV_URL" ASKFOLIO_STATE_SECRET="$BACKLOG_DEV_STATE_SECRET" node packages/service/dist/main.js & pid=$!
sleep 3; curl -s localhost:8787/v1/health                                                        # state "ok"
kill -TERM $pid; wait $pid
pnpm lint && pnpm typecheck && pnpm test
```
## Notes for the implementer
- Run the Verification block in one container shell (it starts background processes). `http://` is accepted for `ASKFOLIO_STATE_URL` only in development (`docs/10` §7).
- A timed-out mutation may still commit in Convex; the effect is a counter or ledger row counted on both sides, which errs on the safe side (`docs/05` §8.5). Do not try to deduplicate.
- Question-log rows written in memory are never replayed (D23); do not add them to `replayDegraded`.
- A suspended machine keeps its degraded state across suspend and resume; the probe timer simply resumes.
- Keep every switch decision in one module, so the classification of `docs/05` §8.5 is testable in isolation.
## Execution notes
