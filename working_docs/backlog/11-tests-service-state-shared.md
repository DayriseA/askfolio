# 11 — Tests of service, state and shared: redundancy, names, placement

**Status:** todo
**Depends on:** 10
**Human required:** no
**Size:** M-L

Read `00-overview.md` first.

## Goal

In `packages/service`, `packages/state` and `packages/shared`: remove tests that assert what another test
already asserts with nothing added, tests that compare a constant with itself or pin a text already pinned
byte for byte, and give test files the name of what they cover. Source code is not touched.

## The rule for deleting a test

A test is deleted only when another test, which stays, asserts the same behaviour at the same or a more
realistic level. Before each deletion, name the surviving test in the commit message or the execution
notes. When two tests overlap in part, keep the stronger one and move the extra assertion into it. When in
doubt, keep the test. Keep one test per distinct responsibility.

## Governing documents

- `AGENTS.md`: "Tests"; rules 5 to 7 and 12 (their tests are the last to be thinned)
- `docs/05-agent-runtime.md` sections 1.1, 5.4 and 8.5; `docs/09-job-offer-analysis.md` section 4

## Scope

### In

**Service: agent**

- Provider exhaustion (a 402, a key-limit 403, a moderation 403 that does not count) is asserted at five
  levels. The three tests of `test/agent/loop.test.ts` assert what
  `test/agent/provider-exhaustion.test.ts` asserts through the real provider package, with a weaker,
  hand-built error: delete them. `test/agent/service-wiring.test.ts` starts three services for the same
  pair of outcomes; one proves that `service.ts` wires the callback: keep one. Keep the classification
  unit tests, the real-provider tests and the route tests.
- `test/agent/prompts.test.ts`: the system prompt is pinned by its digest per version and by byte equality
  with `docs/05` section 1.1. Seven more tests restate whole lines of it, with titles tagged by the version
  that introduced each. Keep the digest test, the byte-equality test, and one test that groups the negative
  guards (no model name, no "budget", no "environment variables"); drop the verbatim positive checks and
  the version tags of the titles. Leave the table of past digests alone.
- How segment 1 and the scope block are joined is asserted at four levels: delete the one of
  `test/agent/failover.test.ts`, which the end-to-end test subsumes. The `describe("the default
  configuration")` of `test/agent/anthropic.test.ts` covers the OpenAI-compatible default path: move it to
  the provider or request tests.

**Service: chat and validation**

- `test/chat/review.test.ts` covers the hard stream bound and the validation ledger rows written when
  `validate` throws; its name says neither. Rename it `stream-bound.test.ts` and move the ledger-rows
  describe to `test/chat/persistence.test.ts`.
- The assertion "exempting every span does not unblock the measured bypasses" is made in
  `test/validation/judge-address.test.ts`, `paragraphs.test.ts` and `validate.test.ts`. Keep the pre-check
  level one and the layer level one; delete the one of `paragraphs.test.ts`, which tests the pre-check from
  the per-paragraph file.
- `test/validation/rubric.test.ts`: the rubric is pinned byte for byte against `docs/05` section 5.4, and
  its version and size are checked. Seven more tests assert phrases and paragraph counts of the same text.
  Keep the byte equality, the version and the size bound; drop the phrase assertions. Same for the ten
  phrases of the job-offer prompt asserted in `test/job-offer/postprocess.test.ts`.
- The refusal tests sit in `test/validation/policy.test.ts`: move them to a `refusal.test.ts`.

**Service: job offer**

- There is no `phases.test.ts`: the retry, repair and length logic of `runStructuredPhase`, a function over
  a mock model, is tested only through the whole HTTP route, in `route.test.ts`,
  `structured-phases.test.ts` and `parse-failures.test.ts`, which overlap (the same length-failure path on
  two phases; "retried once with a larger cap" twice; fenced or prose-wrapped JSON parsed in two files).
  Create `test/job-offer/phases.test.ts` with the unit-level cases of `runStructuredPhase` and
  `parseModelJson`, merging the two files named after past work into it. Keep at the route about three
  cases: a schema failure ending in `internal_error`, a length failure ending in `service_unavailable`, and
  the check that no character of the answer reaches the logs.
- `test/job-offer/route.test.ts` loops over five real PDFs, each forking a real extractor, to assert one
  mapping (`ok: false` gives `422 document_unreadable`) that `test/job-offer/pdf-worker.test.ts` asserts
  per reason. Keep the scanned PDF (the `too_short` branch) and one stubbed failing extraction.
- Two tests of `route.test.ts` validate again a report the SSE decoder of the harness already validated:
  assert the expected content instead.
- The `PdfQueue` tests sit in `test/job-offer/multipart.test.ts`: move them to a `pdf-queue.test.ts`.

**Service: state and startup**

- The classification of a state store error is tested at four levels, one of them
  `packages/state/test/http-caller.test.ts`, which owns it. In the service keep the tests of
  `switchesToDegraded`'s own decision and one end-to-end switch per level.
- Four tests of `test/state/degraded-recovery.test.ts` are the one-chunk case of tests in
  `degraded-replay-chunks.test.ts` on the same harness (a failed replay retried at the next probe; a commit
  followed by a timeout; a replay refused as a function error; calls waiting during the replay). Fold them
  into the chunked tests or delete them.
- `test/state/select.test.ts` holds store selection, the startup budget read and the unit tests of
  `StateHolder`. Move the last two blocks to `wiring.test.ts` and `holder.test.ts`.
- `test/config-startup.test.ts`: two tests re-assert single configuration rules that
  `packages/shared/test/config.test.ts` owns. Keep what the service adds: an invalid configuration exits 1
  and prints the name and the rule, never the value.

**State**

- `test/convex/functions.test.ts`, "the budget refusal of turns.admit and sessions.create": the conformance
  suite asserts the same on the same Convex functions.
- `test/memory.test.ts`, "a function error leaves no partial write": it fails in schema parsing before any
  write, so it cannot detect a partial write; the conformance suite asserts the real property on both
  stores.
- `test/rules.test.ts`, "the shared contract imports no Node module": `packages/shared/test/package.test.ts`
  and the shared `tsconfig.json` already cover every shared source file.
- `test/convex/replay-cost.test.ts`: `expect(tables.sessions.every(...)).toBe(true)` also passes when no
  session was created. Assert the number of sessions first.

**Shared**

- `test/limits.test.ts`: three tests restate as literals a dozen defaults that `config-docs.test.ts` already
  ties to `docs/10`. Keep the relational checks and the pins of fixed constants that have no variable;
  delete the literal pins of `LIMIT_SPECS`. If the owner wants the cost ceilings of rule 12 pinned as a
  tripwire, keep those only and say so in the test's comment.
- `test/package.test.ts`: "sources import only zod and each other" is implied by the import-graph test and
  by the type check; "the root entry exports these names" asserts what every consumer's type check
  enforces. Keep the import-graph test and the built-package test.

### Out

- The conformance suite, `rules.test.ts`'s boundary loops, the guard tests, the fail-closed tests of the
  validation layer, the degraded-budget property tests: kept as they are.
- `test/image.test.ts` and its exact-text checks; the tests under `test/dev/`: kept.
- New tests, except the unit-level cases of `phases.test.ts` that replace route-level ones.
- Widget and CLI tests: tasks 12 and 13.

## Acceptance criteria

1. For every deleted test, the execution notes name the test that still asserts the behaviour.
2. No file under `packages/*/src` changes.
3. File names say what they cover: no test file of these three packages is named after a past work item.
4. Rules 5, 6, 7 and 12 each keep at least the tests they had at the route or store level.
5. The execution notes give the number of tests per package before and after.
6. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- Work file by file, one commit per cluster, so that a reviewer can check each deletion against its
  surviving test.
- `git mv` for renames, so that history follows.

## Execution notes
