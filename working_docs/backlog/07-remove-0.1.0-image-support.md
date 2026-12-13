# 07 — Remove the support of the 0.1.0 image

**Status:** todo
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
