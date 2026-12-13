# 13 — Tests of the widget: redundancy, names, two missing tests

**Status:** todo
**Depends on:** 10
**Human required:** no
**Size:** M

Read `00-overview.md` first.

## Goal

In `packages/widget/test`: remove tests that repeat each other, place tests in the file of their subject,
stop asserting prose against literals copied from that prose, and add the two tests whose absence the
audit showed. Source code is not touched.

## The rule for deleting a test

As in task 11: a test is deleted only when another test, which stays, asserts the same behaviour; name the
surviving test in the execution notes; when in doubt, keep.

The suite has two families, tests of the element and tests of the headless client. Asserting the same
behaviour in both is justified where each family runs its own orchestration (decision D13). The overlaps
below are the ones that are not.

## Governing documents

- `docs/08-widget.md` section 7 (states, the notice at 100), `docs/03-api-contract.md` section 8
  (keepalives), `docs/14-headless-client.md`, decision D13
- `AGENTS.md`: `docs/14`'s example and API reference are compared with the reference example and the
  shipped declarations by tests

## Scope

### In

**Two tests to add**

- **A keepalive keeps a stream open.** The service writes `: keepalive` every 15 seconds and `readStream`
  (`src/stream.ts`) re-arms its stall timer on every chunk, comments included. No test sends a keepalive
  during a silence: the three stall tests stop sending after their first frames. A regression that re-armed
  on decoded events only would drop every slow private-tier turn after 45 seconds, unnoticed. Add to
  `test/transport.test.ts` a stream that sends only keepalives at an interval below the stall delay, then
  `done`, and resolves normally. Reword the title of the stall test of `test/turns.test.ts` ("keepalives
  included"), which claims this coverage.
- **A job offer's report at 100.** `test/usage.test.ts`, "a job offer's done at 100: the report, then
  limited", sends a refusal and no `result` event, so the case `docs/08` section 7 describes (the report
  stays shown and is announced first, then the notice) is untested in the element. Keep the existing case
  under its true name (a refused offer at 100) and add the report case: send a `result`, assert that the
  report stays and that the live region reads the summary, then the limit notice.

**Redundancy**

- **The day-usage rule.** `DayUsage` (`src/usage.ts`) holds the rule once, and nothing tests it directly;
  it is proved end to end three times: `test/midnight.test.ts` and `test/client-midnight.test.ts` mirror
  each other scenario by scenario, and `test/client-example.test.ts` covers it once more. Add a unit test of
  `DayUsage` for the rule's own cases (a missing field keeps the last value; a value of an older day never
  replaces a newer one; nothing is read at or after the reset). Then cut each family to what tests its own
  wiring: for the element, the wait from `Retry-After`, health re-checked at the next `open()`, no gauge
  from a response that crossed midnight; for the client, `Health.retryAt` and `usage` after a crossing
  refusal. This unit test replaces mirrored end-to-end cases; it is not an extra scenario.
- **The shared texts.** `AI_DISCLOSURE` is tested twice with the same body (`test/resend.test.ts`,
  `test/client.test.ts`); the full notice strings and disclaimer prefixes are hard-coded in
  `test/client.test.ts`, `test/headless-guide.test.ts` and `test/job-offer.test.ts`, although
  `packages/shared/test/job-offer.test.ts` already checks them against `docs/09`. Keep one test of the
  disclosure; in the client tests assert identity with the shared constants only.
- **Pairs of element tests where the second adds nothing:** Shift+Enter does not send (`api.test.ts`,
  `a11y.test.ts`); the launcher's `aria-haspopup` and `aria-expanded` (`api.test.ts`, `a11y.test.ts`); the
  privacy notice above the input of an empty conversation (`api.test.ts`, `job-offer.test.ts`); the panel
  opening on the unavailable notice (`api.test.ts`, `lifecycle.test.ts`); a `done` at 100 on the same day
  (`midnight.test.ts`, `usage.test.ts`). Keep the more complete test of each pair.
- **`test/upgrade.test.ts`** runs one block for both mount paths. The upgraded path is its subject; the
  created-by-script half repeats `lifecycle.test.ts`. Keep the upgraded path.
- **Guide tests that compare prose with literals copied from the prose**
  (`test/headless-guide.test.ts`, `test/integration-guide.test.ts`, `test/client-build.test.ts`): sentences
  of the guide asserted to be in the guide; "45 seconds" hard-coded although the shared constant exists; a
  third hand-written list of the API's names; `vite.config.ts` read as text for a file name the directory
  listing of the build already proves. Keep the assertions that take their value from code (the disclosure,
  the notices, the storage key, the Turnstile script URL, the observed attributes, the styles), derive the
  number from the constant, and delete the rest. The byte-for-byte comparisons of the example and of the
  declarations with `docs/14` stay.

**Names and placement**

- `test/client-transport.test.ts` holds three unrelated cases: a Turnstile challenge case (to
  `turnstile.test.ts`), a concurrent session creation (to the session module's tests), a replaced global
  `fetch` (to `transport.test.ts`). Move them and delete the file.
- `test/missing-service-url.test.ts`: its three tests belong in the `attributes` block of
  `lifecycle.test.ts`, which already tests a missing and an invalid `service-url`.
- `test/resend.test.ts` also holds the tests of `readServiceUrl` and of the disclosure: move them to the
  file of their subject.
- `test/session-state.test.ts` is the unit test of `src/session.ts`; the other module tests are named after
  their module. Rename it accordingly.

**Small things**

- `test/job-offer.test.ts`: `export const REPORT`, imported by nothing.
- `test/client-types.test.ts`: `expect(ERROR_CODES).toHaveLength(14)` pins a count the compile-time check
  already covers; assert that the list is not empty, which is what the line is for.
- `test/lifecycle.test.ts`: a side-effect import followed by a named import of the same module; a `chat`
  route and an assertion on it in a test that never sends a message.
- `test/a11y.test.ts`: a `query(...)` whose result is discarded.

### Out

- More direct tests of the client's `usage`; splitting the first scenario of `client-example.test.ts`;
  replacing the spies on `LiveRegion` by assertions on the live region; one build shared by the three files
  that build the bundles: not retained (`00-overview.md`).
- `check-size.test.ts`, `copy-and-theme.test.ts`, the attribute-table check of
  `integration-guide.test.ts`, the transcripts tests: proportionate; kept.
- Source code.

## Acceptance criteria

1. The keepalive test fails when `readStream` is changed to re-arm on decoded events only (try it locally,
   revert, and say so in the execution notes).
2. The report-at-100 test asserts the order of the two announcements.
3. `DayUsage` has a unit test; the two midnight files no longer mirror each other.
4. For every deleted test, the execution notes name the test that still asserts the behaviour.
5. No file under `packages/widget/src` changes; `docs/14` is not edited.
6. The execution notes give the number of widget tests before and after.
7. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- The widget tests run under happy-dom with fake timers in places: the keepalive test needs the stall delay
  injected or lowered, as the existing stall tests do.

## Execution notes
