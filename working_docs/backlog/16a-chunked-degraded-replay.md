# 16a — Chunked replay of degraded mode
**Status:** todo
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
