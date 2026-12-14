# 07 — Remove the support of the 0.1.0 image

**Status:** done
**Depends on:** 06
**Human required:** no (the owner's decision is recorded in `00-overview.md`)
**Size:** M

Read `00-overview.md` first.

## Goal

The Convex functions and the `StateStore` contract stop accepting the calls of the image of release 0.1.0.
`visitorBudgetUsd` becomes required, the visitor's spend is always returned, and every branch, test and
paragraph that existed only for that image goes. The compatibility window is stated once.

## Why this is safe

- The service passes `visitorBudgetUsd` on its three calls (`packages/service/src/routes/sessions.ts`,
  `chat.ts`, `job-offer.ts`), from a configuration value that always exists, since release 0.2.0.
- The only deployment is the owner's production, on 0.3.x. `docs/05` section 8.3 allows a narrowing two
  releases after its last caller is gone; four releases have shipped since 0.1.0.
- A push deploys the functions before the image, and the running 0.3.x image already sends the argument, so
  the next push needs no interruption.

## Governing documents

- `docs/05-agent-runtime.md` sections 8.2 and 8.3; `docs/decisions/D15-hosting-state-and-degraded-mode.md`
- `docs/02-architecture.md` section 10; `docs/07-maintainer-cli.md` sections 2.6 and 3.8;
  `docs/12-operator-guide.md` section 8; `AGENTS.md` ("State store" bullets, rules 12, 16 and 17)
- `packages/shared/src/state-store.ts` (the contract)

## Scope

### In

**Contract and code**

- `packages/shared/src/state-store.ts`: `visitorBudgetUsd` required in `CreateSessionInputSchema` and
  `AdmitTurnInputSchema`; `visitorSpend` required on admissions and in `FinishTurnResult`; the comments
  that describe the 0.1.0 image removed.
- `packages/state/convex/lib/validators.ts`: the same fields no longer `v.optional`, and the "Additive …
  image of 0.1.0" comments removed. `packages/state/test/convex/schema.test.ts` compares the validators with
  the Zod schemas: it must still pass.
- `packages/state/src/rules/admission.ts`: `visitorSpendOf` and `visitorOf` lose their "no ceiling"
  branches; the refusal always carries `visitorSpend`.
- `packages/state/src/memory.ts`, `packages/state/convex/sessions.ts`, `packages/state/convex/turns.ts`:
  the conditional spread `...(visitorSpend === undefined ? {} : { visitorSpend })`, written four times,
  becomes a plain field.
- `packages/service/src/state/usage.ts`: the handling of `visitorSpend === undefined`.
- `FinishTurnResult.questionLogId` is typed `string | null` although both stores always insert a row and
  return its id. Make it non-null in the schema and the validator, and remove the `no_row` branch of
  `packages/service/src/validation/observe.ts` with its test.

**Tests**

- Delete `packages/state/test/convex/former-image.test.ts`. Before deleting, check each of its tests
  against the conformance suite: anything it asserts that is current behaviour and asserted nowhere else
  (for example a ledger row with an out-of-range `budget_weight` being refused) moves to the conformance
  suite.
- `packages/state/test/conformance/harness.ts`: `createSessionInput` and `admitInput` omit
  `visitorBudgetUsd` by default, so most scenarios of the suite, and the service tests that reuse these
  fixtures through `@askfolio/state/testing`, exercise the call shape of 0.1.0. Default them to a generous
  ceiling, as `GENEROUS` does for the limits, and extend the exact-shape assertions that now receive
  `visitorSpend`.
- `packages/state/test/conformance/visitor.ts`: the scenarios of a caller without a ceiling.

**Documents**

- `docs/05` section 8.3: remove the paragraph "The functions also accept the calls of the image of the
  first release, 0.1.0 …"; in section 8.2, reword the sentences that describe a caller passing no ceiling;
  in section 9.2, the clause "which is what an image of 0.2.1 sends" (the behaviour is current: the service
  omits `budget_weight` at weight 1; only the history clause goes).
- **One statement of the compatibility window.** Today D15, `docs/02` section 10, `AGENTS.md` and `docs/07`
  section 2.6 say the functions stay compatible with "the running image", while `docs/05` section 8.3,
  `docs/07` section 3.8 and `docs/12` section 8 say "the release currently running and the release before
  it", which is what the rollback procedure relies on. They are two uses of one window: deploying functions
  first needs the running release, rolling an image back needs the previous one. State the window in full
  in D15 and in `docs/05` section 8.3 (the owner of the Convex functions), and make the other four refer to
  it in one clause rather than restate half of it.
- `CHANGELOG.md`: one line under the version in progress. It says that the functions no longer accept an
  image older than 0.2.0, and what a rollback needs (rolling back to 0.2.0 or later works; nothing older
  can run against these functions).

### Out

- `budget_weight` optional on a spend row, `job_offer_prompt_version` optional on a question-log row: both
  are current behaviour, not compatibility.
- The three validation passes of an input (client Zod, `v` validators, Zod in the handler): mandated by
  `docs/05` section 8.3.
- `budgetCloses`, `budgetRefuses` and the other small simplifications of the rules: task 09.
- Any deployment.

## Acceptance criteria

1. `rg "0\.1\.0" packages docs/05-agent-runtime.md` finds no mention of the image of 0.1.0 (version strings
   in unrelated fixtures aside).
2. A `createSession` or `admitTurn` call without `visitorBudgetUsd` is an argument error on both stores,
   asserted by the conformance suite.
3. Every admission, accepted or refused, returns `visitorSpend`, asserted on both stores.
4. The conformance suite runs its scenarios with a ceiling by default.
5. The compatibility window reads the same in the six documents, with its full statement in D15 and
   `docs/05` section 8.3 only.
6. No cost ceiling is weakened: the visitor's daily ceiling is now enforced on every call, and the
   rule-12 tests of `packages/state/test/rules.test.ts` pass.
7. The version rule is applied and `CHANGELOG.md` has its line.
8. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- Change the Zod schemas in `@askfolio/shared` first, then the validators, then the rules and the stores:
  the type checker and `schema.test.ts` lead from there.
- Many `toEqual` literals in the conformance suite assert the exact shape of an admission: they gain
  `visitorSpend`. That is expected, not a regression.
- `packages/state/convex/_generated/` is committed; if the Convex types change, say in the execution notes
  how it was brought in step. No Convex deployment is called.

## Execution notes

**Done.**

- Contract: `visitorBudgetUsd` required in `CreateSessionInputSchema` and `AdmitTurnInputSchema` and in
  `createSessionArgs` / `admitTurnArgs`; `visitorSpend` required on both branches of an admission and in
  `FinishTurnResult`; `FinishTurnResult.questionLogId` non-null (`z.string().min(1)`, `v.string()`). Both
  stores were checked first: `MemoryStateStore.finishTurn` and `turns.finish` always insert the row and
  return its id. The 0.1.0 comments went with them.
- Compatibility checked against the tags: `v0.2.0`, `v0.2.1`, `v0.3.0` and `v0.3.1` all send
  `visitorBudgetUsd` from the three routes and read `visitorSpend` as optional and `questionLogId` as
  nullable, so their calls are accepted and every result they now receive parses. Their refusals already
  carried `visitorSpend` (the stores passed it whenever a ceiling was given), so nothing they receive
  changes in shape.
- Rules: `visitorSpendOf` returns the counter always; `visitorOf` and `budgetRefusal` lose the `null`
  visitor; `admissionRefusal` takes `visitorSpend` as a required argument and always sets it. The four
  conditional spreads (memory ×2, `sessions.ts`, `turns.ts`) are plain fields.
- Service: `usageFields` always sets `visitorShare`; the `no_row` skip of `observe.ts` and its test assertion
  are gone (`questionLogId: string`).
- Tests: `former-image.test.ts` deleted (see below). Conformance harness: `createSessionInput` and
  `admitInput` default `visitorBudgetUsd` to `GENEROUS_VISITOR_BUDGET_USD` (1000); `spendCounter` moved
  from `visitor.ts` to the harness, and the exact-shape `toEqual` literals of `admission.ts`,
  `salts-and-sessions.ts`, `functions.test.ts`, `http-caller.test.ts` and the service's
  `degraded-budget.test.ts` gained `visitorSpend`. In `visitor.ts`, the "without one it returns none" part
  and the "no visitor check runs" scenario became two scenarios: every admission, accepted or refused
  (`rate_limited` by quota, `not_found`, `unauthorized`, `budget_exhausted`, for `admitTurn` and
  `createSession`), returns the counter (criterion 3); a call without `visitorBudgetUsd`, or with a string or
  a negative one, is `invalid_argument` and writes nothing (criterion 2). `rules.test.ts` is unchanged and
  passes (criterion 6).
- Documents: `docs/05` §8.2 (interface block, the two table rows, the two paragraphs on the ceiling), §8.3
  (window stated in full, the 0.1.0 paragraph removed), §9.2 (history clause removed); D15 states the window
  in full; `docs/02` §10, `AGENTS.md`, `docs/07` §2.6 and §3.8, `docs/12` §8 refer to "the compatibility
  window of D15" in one clause. `CHANGELOG.md` 0.4.0 has its line.
- `convex/_generated/` needed no change: `api.d.ts` takes its types from the modules (`typeof import`), and
  no module was added or removed. No Convex command was run.

`former-image.test.ts`, test by test:

1. "its arguments are accepted and its strict schemas read every result": dropped. Everything it asserts
   is the 0.1.0 call shape and its frozen schemas, except that `turns.finish` adds a turn's cost to
   `ip:<hash>:spend`, already asserted by `visitor.ts` ("finishTurn adds the turn's cost…").
2. "a row without budget_weight … counts its cost": the counting part dropped, already asserted on
   `finishTurn` by `visitor.ts` ("a weighted row adds its cost times its weight", daily total 0.4) and on
   `recordSpend`/`replayDegraded` by `spend.ts`; the refusal of an out-of-range `budget_weight` (1.5) was
   asserted nowhere else and moved to the invalid inputs of `finish.ts` ("an inconsistent or incomplete
   input is a function error and writes nothing").
3. "the new argument is optional, typed, and behind the service secret": the secret part dropped (the
   guard on every function is asserted by `functions.test.ts` "a wrong secret makes every operation…" and
   `guard.test.ts`); "optional" is reversed; "typed" (a string `visitorBudgetUsd` refused) moved to the new
   conformance scenario of criterion 2.

**Done beyond the listed files, with reason:**

- `packages/service/src/state/holder.ts`: `#observeVisitorSpend` took `VisitorSpend | undefined` and
  returned early on `undefined`; that branch existed only for a result without the counter, so it went
  with the others (the goal's "every branch … that existed only for that image").
- `packages/state/test/convex/functions.test.ts`: the validator-error test also asserts that
  `sessions.create` and `turns.admit` refuse a call without `visitorBudgetUsd` at the `v` validators. The
  conformance suite stops at `ConvexStateStore`'s client-side Zod check, so without it nothing asserted
  the narrowed function boundary itself.
- `packages/shared/test/state-store.test.ts`: fixtures gained `visitorBudgetUsd` and `visitorSpend`, plus
  two assertions that an admission without `visitorSpend` is refused by the schema.
- Three service tests that build inputs by hand (`chat/review.test.ts`, `state/select.test.ts`,
  `state/degraded-budget.test.ts`) gained `visitorBudgetUsd: 1000`.
- The comment of `SpendRowSchema.budget_weight` lost "and an image of 0.2.1 or earlier never sends it",
  the same history clause as the one removed from `docs/05` §9.2.
- `docs/decisions/README.md`, the index row of D15: "compatibility with the running image preferred"
  became "its compatibility window preferred", so the index does not restate half of the window.

**Follow-ups noticed (not done):**

- `docs/03-api-contract.md` and `UsageFieldsSchema` keep `visitorShare` optional in the HTTP API. The
  service now always sends it on the responses that carry the usage fields, but the API contract and the
  clients were left as they are (another contract, read by the widget and the headless client).
- `validators.ts` still marks `budget_weight` and `job_offer_prompt_version` "Additive (docs/05 §8.3 …)",
  which describes how they were introduced rather than what they are (out of scope by the task).
- `packages/state/convex/turns.ts`, the doc comment of `admit`, has a line well over the width of the file
  (it was so before).

Also done: `scripts/dev/state-smoke.mjs` passes `visitorBudgetUsd` (the default of
`ASKFOLIO_VISITOR_DAILY_BUDGET_USD`) on its `createSession` and `admitTurn` calls, which the store now
requires. The direct mutation tests of `functions.test.ts` refuse a `budget_weight` out of range inside the
handler, and the weighted-row scenario of `conformance/visitor.ts` asserts the budget a finish returns.
