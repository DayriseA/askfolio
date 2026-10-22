# 16a — Chunked replay of degraded mode
**Status:** done
**Depends on:** 16
**Human required:** no
**Size:** S
## Goal
Recovery from degraded mode (task 16, `docs/05` §8.5) sends everything the memory store recorded in one `replayDegraded` mutation. A Convex mutation takes arrays of at most 8192 elements and writes at most 8192 documents, so a long or busy outage (many ledger rows, counters or revocations) makes that mutation fail at every probe: the service stays degraded until it restarts, and a restart loses the memory spend that was never replayed. Recovery must replay in bounded chunks, each one consumed from memory once it committed, so that it always completes and never undercounts.
## Governing documents
- `docs/05-agent-runtime.md` §8.2 (`replayDegraded`, `spend.replayDegraded`), §8.5 (recovery, "a timed-out mutation may still commit … errs on the safe side")
- `docs/decisions/D20-degraded-mode-without-state-store.md`
- `AGENTS.md` rule 12 (an outage lowers the budget, never lifts it)
- `00-spec-feedback.md` S60, S61, S77 (f), (g)
- Task 16 execution notes and review
## Scope
### In
- `packages/service/src/state/recovery.ts`: the replay sent as a sequence of `replayDegraded` calls, each within a named limit of `@askfolio/shared` (elements per array and documents written per call, with a margin under the Convex limits), ledger rows first; after each committed chunk, its rows, counters and revocations are consumed from what remains to replay, so the next probe resumes after the last committed chunk instead of starting again.
- Safety on commit-then-timeout: a chunk whose call failed is resent at the next probe; the only possible effect is a ledger row counted twice (the safe side). Counters (`max`) and revocations stay idempotent. Spend is never dropped from memory before its chunk committed.
- The memory side of the export (a cursor, or rows removed from the memory store once replayed) without changing the `StateStore` interface; if `@askfolio/state` needs a new `MemoryStateStore` method, it is added there with its own tests.
- The switch back happens only after the last chunk committed, with no memory turn in flight; calls keep waiting for the replay gate between chunks (task 16).
### Out (explicitly deferred to which task)
- Any change to the Convex functions or their validators: none needed, `spend.replayDegraded` already accepts any subset.
- Persisting memory spend across a restart: out of V1 (D20).
## Deliverables
- `packages/service/src/state/recovery.ts`, the chunk limits in `@askfolio/shared` `limits.ts`, tests under `packages/service/test/state/degraded-replay-chunks.test.ts`
## Acceptance criteria
1. A memory store holding exactly one chunk's worth of ledger rows replays in one call; one row more replays in two calls; 20 000 ledger rows and 9 000 counters replay completely, no call exceeding the limits (asserted on the convex-test caller).
2. A replay failing at chunk k of n stays degraded; the next probe sends chunks k to n only; the day's Convex total equals the memory spend exactly when no chunk committed and then failed.
3. A chunk that commits and then times out is resent: the total is at most one chunk's spend above the memory spend, never below it; counters equal the memory values.
4. Requests made between two chunks wait for the gate and run on the store in use once the replay settled; nothing written to memory during the replay is lost.
5. The task 16 degraded-mode tests still pass.
## Verification
```bash
node scripts/container.mjs -c 'pnpm --filter @askfolio/service test state && pnpm build'
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test'
```
## Notes for the implementer
- Keep the single-call path when everything fits one chunk: it is the common case.
- Never send a chunk built from memory content written after the gate closed.
## Execution notes
- `@askfolio/shared` `limits.ts`: the Convex per-mutation limits the replay stays under (`CONVEX_MAX_ARRAY_ELEMENTS` 8192, `CONVEX_MAX_DOCUMENTS_WRITTEN` 16 000 since the review, `CONVEX_MAX_INDEX_RANGES_READ` 4096), the ceilings of one replay call (`REPLAY_CHUNK_MAX_ELEMENTS` 2000 per array, `REPLAY_CHUNK_MAX_WRITES` 4000, `REPLAY_CHUNK_MAX_READS` 2048) and the worst-case cost of each element of `spend.replayDegraded` (`REPLAY_COSTS`).
- `@askfolio/state` `MemoryStateStore`: `pendingReplay()` (ledger rows not marked, counters above the count a committed chunk carried, revocations not carried) and `markReplayed(chunk)`; ledger rows and day totals stay in memory (the degraded budget and `exportForReplay` are unchanged); each chunk row marks the first equal pending row, so a row is never marked unsent; retention drops the marks of deleted documents. The `StateStore` interface is unchanged.
- `packages/service/src/state/recovery.ts`: `replayChunks` cuts what is pending into chunks, ledger rows first, each within the ceilings (one empty chunk when nothing is pending, so the common case stays one call). The chunks are built once when the gate closes; each committed chunk is marked replayed and its `BudgetState` fed to the remote mirror; the switch back happens only after the last chunk, with no memory turn in flight and nothing pending, otherwise `busy` and `state_recovery_deferred`. `state_recovery_failed` carries `committedChunks` and `chunks`. `degraded.ts`: comments only.
- No Convex function or validator changed (backward compatibility of `docs/05` §8.3 holds trivially); `docs/05` §8.2 (row of `replayDegraded`) and §8.5 ("Recovery" decision) describe the chunked replay.
- Tests: `test/state/degraded-replay-chunks.test.ts` (15) with convex-test enforcing the Convex limits (`transactionLimits`: 16 000 documents written, 4096 index ranges); the harness gained `failNth`, the arguments of every call and per-call deployments (`shardOperations`, used by the 20 000-row case only, because convex-test scans every document on each indexed read: 163 s on one deployment, 10 s sharded; the limits are per mutation either way). `@askfolio/state`: `test/convex/replay-cost.test.ts` (6: a full worst-case chunk of each kind and a mixed one under limits equal to the ceilings, the single unbounded call refused), `memory.test.ts` (6 for `pendingReplay`/`markReplayed`). `makeConvex` takes `transactionLimits`.
- Mutation check (by hand, not committed): without `markReplayed` at least 20 tests of the recovery and chunk files fail (recovery never completes); without the post-replay pending check the lease test fails.

### Decisions and feedback items
- Added S78, sub-questions (a) to (h) ((g) and (h) from the review), default applied: the limits and margins (index ranges bounded too, since a counter costs up to five), the cost model, the memory marks, content written during the replay (`busy` instead of switching back), the partial-failure log and mirror, no Convex change. S77 (g) points to S78. S77 (f) and S60 relied on.

### Deviations
- Beyond the scope text, the post-replay check also closes a window of task 16: a lease finished on memory after `release` during the replay lands on memory (pinned calls skip the gate), and its rows were dropped with the memory store; now the probe returns `busy` and the next probe replays them.
- The chunk ceilings also bound index ranges read (`REPLAY_CHUNK_MAX_READS`), which the task did not name (S78 (a)).

### Verification
- Container: `pnpm --filter @askfolio/service test state` 13 files, 169 tests; `pnpm build` passes; `pnpm lint && pnpm typecheck && pnpm test` pass (shared 270, state 271, cli 495, service 291, widget 1; after the review state 273, service 296). No live check (the Verification has none). No control bytes in the changed documents.
- Acceptance criteria: 1 (2000 rows one call, 2001 two, 20 000 rows and 9000 counters in 33 calls, each within the ceilings and under the enforced limits, the same content in one call refused), 2 (five fault kinds at chunk 3 of 4; the next probe sends exactly chunks 3 and 4; totals equal), 3 (commit then timeout at chunk 3: total = memory + that chunk's spend, counters equal, revocations once), 4 (calls held between chunks run on Convex after success; a memory lease finished between chunks is replayed at the next probe), 5 (task 16 tests unchanged and passing).

### Follow-ups
- None.

### Review
The independent review approved with fixes; all five findings are accepted and fixed. (1) Major: a full chunk under `ASKFOLIO_STATE_TIMEOUT_MS` (3 s) could commit after the deadline at every probe, never be marked, and grow the remote total by one chunk per retry. Now the replay call has its own deadline, `STATE_REPLAY_TIMEOUT_MS` (20 s, the longer of the two applies; `createHttpCaller` takes `operationTimeoutsMs`, `select.ts` passes it), and a replay timeout halves the chunk ceilings for the next probe (`replayCeilings`, at most `REPLAY_CHUNK_MAX_HALVINGS` = 6, the floor still holding one worst-case element of each kind), restored by a probe whose every chunk committed; `state_recovery_failed` carries `halvings`. Tests: a chunk that commits and then times out at every size above a quarter chunk completes through 250-row chunks, the rows counted twice exactly 2000 + 1000 + 500 (under two full chunks, never below the memory spend), the full ceilings back at the next outage; timeouts at every size stop at the floor; a connection failure keeps the ceilings; the per-operation deadline of the HTTP caller. `docs/05` §8.5 and S78 (g) describe it. The optional live measurement was not made: a max-size chunk would write 2000 test ledger rows into the R8 development deployment's day total. (2) Minor: a lease finished after `release` and after recovery now finishes on the side in use instead of the dropped memory store (`holder.ts` `#finish`), with a test. (3) Nit: `markReplayed` scans forward per chunk row and skips a row with no equal pending row, with a test. (4) Nit: `CONVEX_MAX_DOCUMENTS_WRITTEN` is 16 000 (the current limit and convex-test's default), in `limits.ts`, the test harness, `docs/05` §8.5 and S78 (a); the ceilings are unchanged (the Goal above keeps its original wording). (5) Nit: `state_recovered` `replayedSpendRows` counts the rows of the probe that recovered (`StoreSwitch.restore` takes it), with a test. Mutation check: removing the halving fails 3 tests, pinning the finish to the dropped store fails 1.
