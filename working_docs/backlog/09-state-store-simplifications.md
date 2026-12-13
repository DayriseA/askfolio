# 09 — State store: small simplifications

**Status:** done
**Depends on:** 07
**Human required:** no
**Size:** S-M

Read `00-overview.md` first.

## Goal

Remove the small repetitions between the two `StateStore` implementations and between the service's holder
and the stores, without merging the implementations. No behaviour changes.

## Governing documents

- `docs/05-agent-runtime.md` section 8 (the stores, well-formed strings, the functions)
- `packages/shared/src/state-store.ts`
- `AGENTS.md` rules 12 and 17

## Scope

### In

- **One projection of a successful admission.** The refusal of an admission is built by a shared rule
  (`admissionRefusal`), but its success result is built by hand four times: in `packages/state/src/memory.ts`
  (`createSession`, `admitTurn`) and in `packages/state/convex/sessions.ts` and `convex/turns.ts`. Add its
  counterpart next to `admissionRefusal` in `packages/state/src/rules/admission.ts` and use it in the four
  places. The stores keep their own reads and writes.
- **The visitor's counter read once per admission.** The admission decision reads the visitor's counter to
  decide and does not return it, so each store reads it again for the result (`visitorSpendOf` called
  twice). Let the decision return it.
- **Two forwarding wrappers.** `budgetCloses` and `budgetRefuses` (`packages/state/src/rules/budget.ts`)
  exist for one caller and fabricate a day of `""` to reuse the `BudgetState` versions. Have the caller
  pass a `BudgetState`.
- **The kind of each function stated once.** Whether a Convex function is a query or a mutation is stated
  in `packages/state/src/convex-functions.ts` (by type only), again in the `QUERIES` set of
  `packages/state/src/convex-store.ts`, and again in a list of `packages/state/test/convex/guard.test.ts`.
  A query added to the table and forgotten in the set would be sent as a mutation. Keep one run-time source
  and derive the others. Type `operationOf` as returning a `StateFunctionOperation`, which removes the cast
  in `packages/state/src/http-caller.ts`.
- **Strings made well formed once.** `docs/05` section 8 requires every string sent to the store to be well
  formed. Both stores do it on every input and the conformance suite asserts it on both. The service's
  holder (`packages/service/src/state/holder.ts`) and recovery (`src/state/recovery.ts`) do it again before
  calling the store, so a replay chunk is deep-copied three times. Remove the calls from the holder and from
  recovery, correct the holder's header comment, and rename the variables called `valid`, which suggest a
  validation that does not happen there. The test of `packages/service/test/state/select.test.ts` that
  spies on the holder's copy goes; the store-level tests stay.

### Out

- Writing the sequence of reads and writes of an operation once for both stores: not retained
  (`00-overview.md`).
- The lease, the reservation, the seed check, the health providers of the holder: not retained.
- Moving the HTTP-specific types out of `convex-errors.ts`, the three ways sibling modules log an error
  class, the three near-identical observation methods of the holder: left.

## Acceptance criteria

1. The success result of an admission is built in one place; both stores call it.
2. One run-time table says which functions are queries; the guard test derives its expectation from it or
   checks it against the modules, not against a second hand-written list.
3. Before removing the holder's `wellFormed` calls, confirm that every path from the holder and from
   recovery to a store goes through that store's own pass, and that nothing the holder keeps for itself
   (counter cache keys, revocations) depended on the copy. State the result in the execution notes. If one
   path does not go through a store's pass, keep the call on that path.
4. The conformance suite and the degraded-mode tests of the service pass without edit of their assertions.
5. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- The memory store's atomicity relies on having no `await` inside an operation (see the header of
  `memory.ts`): a shared rule must stay synchronous and pure.
- Code under `packages/state/src/rules/` also runs inside Convex: no Node built-in, no clock, no timer.

## Execution notes

What was done:

- **Admission success projection.** `admissionSuccess(decision, value)` sits next to `admissionRefusal`
  in `src/rules/admission.ts`. Both successful decisions now carry `budget` (the state of the UTC day of
  `now`, as read), `counters` and `visitorSpend` (a shared `AdmittedDecision` shape), so
  `MemoryStateStore.createSession`/`admitTurn` and `convex/sessions.ts`/`convex/turns.ts` each return
  `admissionSuccess(decision, value)`. The stores keep their own reads and writes.
- **Visitor counter read once.** `decideSessionCreation` and `decideTurnAdmission` read the visitor's
  counter once and return it in every decision, refusals included. `admissionRefusal(decision, budget)`
  takes it from the decision. `visitorSpendOf` is now private to `admission.ts`, and `visitorOf` is gone.
  `decideTurnAdmission`'s session and conversation checks moved into a private `sessionRefusal`, so that
  every refusal gets the counter at one point. The order of the checks is unchanged.
- **Budget wrappers.** `budgetCloses` and `budgetRefuses` were removed. `budgetRefusal` takes a
  `BudgetState`, built by the decision with `budgetStateOf(utcDayOf(now), spend)`, which is the same
  value the stores used to build for the result, so the day is no longer made up. `tripsKillSwitch` is
  `!budget.exhausted`, which is the same as `exhausted_at === null`.
- **Function kinds stated once.** `queryRef` in `src/convex-functions.ts` records each query's name.
  `isQueryFunction(reference)` reads that record, and `ConvexStateStore`'s `send` uses it in place of the
  `QUERIES` set, which is gone. The guard test checks `isQueryFunction` of every entry against the kind
  of the registered function in the modules, with no hand-written list. `operationOf` returns
  `StateFunctionOperation | null`, and the cast in `http-caller.ts` is gone.
- **Well-formed strings.** The `wellFormed` calls of `StateHolder` (`dailySalt`, `createSession`,
  `admitTurn`, `recordSpend`, `budgetState`, `lease.finish`, `lease.recordObservation`) and of `Recovery`
  (the replay chunk) were removed. The holder's header comment now says the stores do this, and the
  variables called `valid`/`validDay` are gone. The test "makes every string well formed before the
  store sees it" of `service/test/state/select.test.ts` was removed. The store-level conformance
  scenarios (`test/conformance/well-formed.ts`) stay.

Acceptance criterion 3, checked:

- Every store the holder or recovery can reach is a `ConvexStateStore` (configured store, recovery's
  remote) or a `MemoryStateStore` (development store, degraded store). No other `StateStore`
  implementation exists outside tests. Every operation of both runs its input through `parseInput`, and
  `parseInput` applies `wellFormed` before the schema check. So every path still goes through a store's
  own pass.
- What the holder keeps for itself after a call comes from the store's result (counters, visitor spend,
  budget) or from `sessionId`, `now` and `expiresAt` of the input. `SessionIdSchema` is
  `^[A-Za-z0-9_-]{22}$`: any accepted id is ASCII, and `wellFormed` returns it unchanged. An id with a
  lone surrogate fails the store's schema, the call rejects, and nothing is observed. So the counter
  cache keys and revocations never depended on the copy.
- The recovery chunk comes from `MemoryStateStore.pendingReplay`, whose contents were already parsed (so
  made well formed) when written. `markReplayed` always received the original chunk.

Differences, none observable:

- `decideTurnAdmission` now computes the quotas, the budget state and the visitor's counter before the
  session checks. All three are pure and read counters the stores already read. The results are
  identical.
- The decision objects (an internal type of `src/rules/`) carry `visitorSpend` and, on success,
  `budget`. Three expectations of `test/rules.test.ts` that compare whole refusal decisions with
  `toEqual` gain the `visitorSpend` field ("Retry-After is the latest reset…", "other turns in
  flight…", "no room for one more turn…"). Their other fields are unchanged.
- In `test/rules.test.ts`, the calls of `budgetCloses`/`budgetRefuses` became
  `budgetStateCloses`/`budgetStateRefuses` on `budgetStateOf(day, row)`. That covers the "budget" tests
  and the rule-12 test "beyond whole cents…". The asserted values are unchanged.
- No contract changes: `StateStore` operations, Convex function arguments and results, and the schema
  are as before. `CHANGELOG.md` is untouched.

Follow-ups noticed (not done):

- `finishTurn` builds the visitor's spend counter by hand in `MemoryStateStore` and in `convex/turns.ts`
  (`visitorSpendRef` plus a count). That is the same projection as the now-private `visitorSpendOf`.
- `wellFormed` is still exported from `@askfolio/state` (through `rules/index.ts`), but nothing outside
  the package uses it any more.
- `StoreSwitch.#validSeed` (`service/src/state/degraded.ts`) has the same misleading `valid` naming.
