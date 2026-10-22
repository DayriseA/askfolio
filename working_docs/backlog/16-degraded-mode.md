# 16 — Degraded mode: store switch, counter cache, degraded budget, recovery
**Status:** done
**Depends on:** 15
**Human required:** no (uses R8, the development deployment, for one live check)
**Size:** M
## Goal
When Convex is out of reach or refuses the service as a whole, the service keeps answering from its in-process `MemoryStateStore` under a reduced daily budget, without ever making a counter more permissive, reports `state: "degraded"` in health and logs, probes Convex in the background, replays what it recorded in memory and switches back as soon as a probe succeeds (D20, `docs/05-agent-runtime.md` §8.5). An error that visitor input could provoke never switches.
## Governing documents
- `docs/05-agent-runtime.md` §8.5 (switch, what keeps working, counters never more permissive, what does not, degraded budget, recovery), §8.2 (`replayDegraded`, `recordSpend`, `ping`), §9.2 (budget check in degraded mode)
- `docs/03-api-contract.md` §4.2 (session record created on first use), §9 (`state` field)
- `docs/06-security-and-abuse.md` §4.2 (degraded-mode ceilings), §8 (secret rotation passes through degraded mode), §11 ("State store unreachable"), §13 ("Degraded mode" and "Input to the store" bullets)
- `docs/10-configuration-reference.md` §2.7 (`ASKFOLIO_STATE_TIMEOUT_MS`, `ASKFOLIO_STATE_RETRY_MS`, `ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION`), §5 (degraded budget note)
- `docs/decisions/D20-degraded-mode-without-state-store.md`
- `AGENTS.md` rule 12 (a state store outage lowers the budget, never lifts it)
## Scope
### In
- The holder of task 15 becomes a switching store (`src/state/degraded.ts`): a `ConvexStateStore` call that throws `StateUnavailableError` (transport failure, HTTP 5xx, timeout past `ASKFOLIO_STATE_TIMEOUT_MS`, a refusal by the deployment, `state_unauthorized`) moves the single reference to the process's `MemoryStateStore`, retries the failed operation once there, logs `state_degraded` at `error` (error class only, never arguments), and flips the health `state` provider to `"degraded"`. A `StateFunctionError` never switches: the caller gets it (the route answers `internal_error`); when it comes from `turns.finish`, the turn's ledger rows are retried alone with `recordSpend` (on Convex, or on memory if that call switches), so spend is never lost.
- Counter cache: the last counter values and revocations returned by Convex for the current windows (every admission returns its counters after the increment), pruned when a window expires; on a switch the memory store starts from them (task 05 constructor option). A process that starts while Convex is unreachable starts degraded with an empty cache.
- Degraded budget, per UTC day: `min(ASKFOLIO_DAILY_BUDGET_USD × ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION, ASKFOLIO_DAILY_BUDGET_USD − T)`, `T` the last `total_usd` of that day seen from Convex (the fraction alone when none was seen), passed as the budget argument of every memory admission; health `budget: "exhausted"` when it is reached.
- Recovery: every `ASKFOLIO_STATE_RETRY_MS`, `ping` on Convex (timer `unref`); when a probe succeeds and no turn is in flight on the memory store, one `replayDegraded` with `exportForReplay()` of the memory store, then the reference moves back to Convex, the memory store is replaced by a fresh one, `state_recovered` is logged and health reports `"ok"`; a failed replay stays degraded until the next probe. Turns admitted on one side finish on the same side (each turn keeps the store it was admitted on).
- Startup: a failed `budgetState` read (task 15) starts the service degraded.
- In-flight tracking per store, used by recovery and by `reservedUsd`.
### Out (explicitly deferred to which task)
- Using admission and end-of-turn writes in chat and job-offer routes: 20, 21 (they call the holder; this task makes the holder switch).
- The manual degraded-mode trial against production: task 27 checklist (`docs/11` §1.6).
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
7. Through the holder, admitting a turn of a conversation started before the switch returns `not_found` in degraded mode (the route maps it to `404` in task 20, which the widget handles, `docs/08` §5); a valid token's session gets a record on first use in memory.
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
- Question-log rows written in memory are never replayed (D20); do not add them to `replayDegraded`.
- A suspended machine keeps its degraded state across suspend and resume; the probe timer simply resumes.
- Keep every switch decision in one module, so the classification of `docs/05` §8.5 is testable in isolation.
## Execution notes
- `src/state/degraded.ts`: the switch decisions in one module. `switchesToDegraded(side, error)`: only a `StateUnavailableError` (classified by `classifyStateError` of `@askfolio/state`) of the configured Convex store switches; a `StateFunctionError`, any other error and every error of a memory store never do. `StoreSwitch`: `degradeNow` builds a `MemoryStateStore` seeded from the counter cache (task 05 `seed` option), starts its retention, logs `state_degraded` at `error` (operation, reason, error class), arms the recovery probe; `restore` merges the memory store's counters and revocations into the cache, drops the store and logs `state_recovered`. `StoreSide` counts the turns in flight per store. A replay gate makes calls wait while `replayDegraded` is in flight.
- `src/state/counter-cache.ts`: highest value seen of every counter of the current windows (from every admission), revocations (an `unauthorized` refusal of an unexpired token, off-topic finishes counted with `offTopicRevokes`), pruned at window end or session expiry (the token's, else the longest TTL from the first sighting); `seed(now)` for a switch, `merge` at recovery.
- `src/state/degraded-budget.ts`: `degradedAllowanceUsd` (`min(budget × fraction, budget − T)`, never negative, 0 for a day whose kill switch tripped in Convex) and `DegradedBudget` (allowance per UTC day from the remote mirror, the memory states of the current outage, the health `budget` field in every mode).
- `src/state/recovery.ts`: the probe every `ASKFOLIO_STATE_RETRY_MS` (`setInterval` with `unref`, injectable scheduler), `ping`, then, when no memory turn is in flight, one `replayDegraded` (ledger rows, counters of the current windows, revocations) and the switch back; a failed replay stays degraded; probes never overlap.
- `src/state/holder.ts`: the holder owns the switch, the cache, the degraded budget and the recovery. Every call runs on the store in use; a Convex outage switches and retries once on memory. Memory admissions get the day's allowance as their budget, and every admission a reservation of at least 0.05 USD per turn in flight on either store. `admitTurn` returns `{ admission, turn }`: `turn` is a `TurnLease` (`finish`, `recordObservation`, `release`) bound to the store the turn was admitted on, counted in flight from before the admission call. A function error of `finish` retries the ledger rows alone with `recordSpend` on the same store (switching if that call hits an outage), then reaches the caller. Budget states feed the remote mirror (configured store) or the degraded budget (degraded memory). Counters seen from Convex while degraded raise the memory store (its `replayDegraded`). `replace`, `finishTurn` and `replayDegraded` are gone from the holder.
- `budget-mirror.ts`: `latest()` and `stateOf(day)`. `wiring.ts`: holder options from the configuration, `healthBudget` and `stateStatus` for health, `stop()` stops the probe; `readStartupBudget` now starts the service degraded through the holder. `app.ts` and `health.ts`: health reads the two providers (`OK_STATE` removed). `routes/sessions.ts`: the `503` on an unreachable store is gone (the holder switches). `salt-cache.ts`: `clear()` removed, the salt is kept across switches (S77 (a)).
- Tests: `test/state/degraded-{switch,counters,budget,recovery,service}.test.ts` (90 tests) with `degraded-harness.ts`: `ConvexStateStore` over the convex-test caller wrapped in a fault-injecting caller (connection error, HTTP 503, timeout, missing function, `state_unauthorized` from the real guard, validator error from the real validators, handler error, commit then timeout, held calls), a fake clock and a manual probe scheduler; `degraded-service.test.ts` also runs the real HTTP caller over a fake `fetch` (503, 403, timeout, function-failure body). `@askfolio/state/testing` exports more fixtures of the conformance harness (`admitInput`, `finishInput`, `createSessionInput`, `spendRow`, `sessionId`, `conversationId`, `GENEROUS`, `readTables`). Task 15 tests updated: the holder constructor, startup degraded instead of `startup_budget_failed`, `201` instead of `503` in session creation, the request log carrying the hash of the degraded session request.
- Mutation check (by hand, not committed): removing the seed, the allowance, the early in-flight count, the memory raise, the gate, the exhausted-day rule, the reservation, the spend retry, the off-topic cache or the budget routing each fails at least one test; making function errors switch fails 17. Removing the merge at recovery fails none: the cache already observes every admission and off-topic finish on both stores, so the merge is a redundant safety.

### Decisions and feedback items
- Added S77, ten lettered sub-questions (a) to (j), default applied: the salt kept across switches (with its known limit), the edge cases of `T`, the reservation across stores, the turn lease, the cache's revocations and pruning, calls during the replay and a stale outage after recovery, what the replay sends, health while degraded, the log lines, the retention of the degraded memory store.
- S60 default relied on (placeholder records for seeded and replayed session counters, completed on first use; sticky `exhausted` within a day, hence an allowance of 0). S61 default relied on (`StateUnavailableError` versus `StateFunctionError`; a missing function is a refusal). S76 (a) completed (health `budget` while degraded); S76 (f) replaced by the switch. S52 answer applied (the service clock supplies every `now`).

### Deviations
- The holder exposes turns as leases instead of the bare `admitTurn` and `finishTurn` of `StateStore` (S77 (d)); tasks 20 and 21 call `admitTurn`, then `turn.finish`, and `turn.release` in their `finally`.
- Calls wait for an in-flight replay (S77 (f)); the documents only say that recovery waits for in-flight memory turns.
- No document changed: every choice is in S77.

### Verification
- Container, one script: `pnpm --filter @askfolio/service test state` 12 files, 150 tests; `pnpm build` passes; unreachable URL (`http://127.0.0.1:9`, timeout 500 ms): health `"state":"degraded","budget":"ok"`, `POST /v1/sessions` `201` with an `af1.` token (printed cut), one `state_degraded` line, the secret absent from the log, `SIGTERM` exit 0; live against the R8 development deployment (deploy keys and production values unset after sourcing `.env.backlog`): health `"state":"ok","budget":"ok"`, no `state_degraded`, the secret absent from the log, exit 0.
- Baseline: lint (biome, 273 files; dependency check), typecheck, test (shared 270, state 259, cli 495, service 272, widget 1), build pass.
- Acceptance criteria: 1 in `degraded-switch` (each outage, including the real guard's `state_unauthorized`; the keys of the log line) and `degraded-service` (real HTTP caller); 2 in `degraded-switch` (validator and handler errors from `turns.admit`, a schema-invalid input that never leaves the process, `conflict`, lone surrogates stored as U+FFFD, `turns.finish` validator and handler errors with the rows in `spend.record`, the retry hitting an outage); 3 in `degraded-counters` (session and IP quotas across the switch, the salt kept, revocations both ways, a late Convex admission, a flapping store over four cycles, a stale failure after recovery, the cache rules); 4 in `degraded-budget` (allowance table and bounds, fraction, `budget − T`, an exhausted day, fraction 0, reservations on both stores, a day boundary, a flapping store keeping the day at the budget, health after recovery, the provider-402 flag); 5 in `degraded-recovery` (replay and switch back, waiting for a memory turn, a turn admitted during the probe, Convex turns across the switch, failed, committed-then-timed-out and refused replays, overlapping probes, calls during the replay, the timer and shutdown); 6 in `degraded-service` and `select.test.ts`; 7 in `degraded-recovery` (`not_found` for a conversation of the other side, a record on first use in memory); 8 by the live check above.

### Follow-ups
- Tasks 20 and 21: use `holder.admitTurn` and the returned lease (`finish` once, `release` in `finally`), and `lease.recordObservation` for observation mode.
- A replay is one mutation: a very long outage could exceed the Convex argument limits (8192 array elements) and fail at every probe; chunking would be a new task if that ever matters.
