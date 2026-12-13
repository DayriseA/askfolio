# 09 — State store: small simplifications

**Status:** todo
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
