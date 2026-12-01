# 63 — A reservation refuses a request, it does not close the day
**Status:** in-progress
**Depends on:** 43
**Human required:** no (the owner's decision of 2026-12-01; no paid run; the production push is the one of task 43, and includes the state store's functions)
**Size:** S
## Goal
Before a turn starts, the service checks `total_usd + reserved >= budget`, where `reserved` is 0.05 USD per turn in flight (`docs/05-agent-runtime.md` section 9.2). When the check refuses, it also sets `daily_spend.exhausted_at`, and the service is closed for every visitor until 00:00 UTC. So turns in flight can close the day although the money they reserved was not spent: in degraded mode (an allowance of 0.50 USD by default) ten turns in flight would do it, and with a small daily budget a few.

The owner's decision, 2026-12-01: a refusal while the reservations make the sum reach the budget is temporary. When the turns in flight finish and their real cost is recorded, requests are admitted again as long as budget remains. The day closes only when the recorded spend itself reaches the budget.

## Governing documents
- `docs/05-agent-runtime.md` sections 8.2, 8.5, 9.2 and 9.3; `docs/06-security-and-abuse.md` section 4 (T2, the budget, degraded mode); `docs/03-api-contract.md` sections 2 and 4 (admission, error codes, `Retry-After`); `docs/10-configuration-reference.md` section 5
- D7, D19, D20, D29; `AGENTS.md` rule 12 (no cost ceiling removed or weakened: every request that the check refuses today is still refused; only what stays closed afterwards changes)
## Scope
### In
- The admission rule (`packages/state/src/rules/`), applied by both state stores (memory and Convex) and by the degraded mode: the request is refused whenever `total_usd + reserved >= budget`, as today; `exhausted_at` is set only when `total_usd >= budget` (the recorded spend alone).
- What the refused visitor receives when the refusal is only due to reservations: a temporary refusal with a short `Retry-After`, not "until 00:00 UTC". Use an error code the API already has for a temporary refusal if one fits; a new code is a contract change to justify.
- `GET /v1/health` and the widget's disabled state: closed only when the day is closed.
- Tests (the rules, the conformance suite of both stores, the service's admission and degraded-mode tests), and the documents above.
### Out (explicitly deferred to which task)
- The reservation's value, the budget, the degraded fraction, the quotas: unchanged.
- Provider exhaustion (a 402 or a key-limit 403): unchanged, it closes until 00:00 UTC.
- A spend ceiling per visitor: task 62.
## Deliverables
- The change, its tests, the documents; execution notes.
## Acceptance criteria
1. With recorded spend below the budget and reservations that make the sum reach it, a new request is refused, `exhausted_at` stays null, and once the turns in flight have finished with a real cost that leaves budget, the next request is admitted; in both stores and in degraded mode.
2. With recorded spend at or above the budget, the request is refused, `exhausted_at` is set and the day stays closed until 00:00 UTC, as today.
3. No request that was refused before this task is admitted by it: the check `total_usd + reserved >= budget` still refuses.
4. The temporary refusal tells the client when to retry, and neither the widget nor the headless client treats it as the day's end.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
## Notes for the implementer
- The rule lives in `packages/state/src/rules/budget.ts` and `admission.ts` (`budgetRefusal`, `tripsKillSwitch`); `packages/state/src/memory.ts` and `packages/state/convex/lib/db.ts` apply the decision.
- The Convex functions change: say in the execution notes what the production push must deploy and in which order (`docs/07-maintainer-cli.md`).
- No real provider and no real Convex deployment in tests.
## Execution notes
