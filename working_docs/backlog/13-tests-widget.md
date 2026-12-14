# 13 — Tests of the widget: redundancy, names, two missing tests

**Status:** done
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

Widget tests: 458 before, 453 after (32 files instead of 33). Shared 413, state 337, service 962 and
cli 903 unchanged. No file under `packages/*/src` changes; `docs/` is not edited.

**Added.**
- `transport.test.ts`, "not stalled while keepalives come within the stall delay, however long no
  event comes": stall delay 100 ms, eight `: keepalive` comments 20 ms apart, then `done`; ends
  `done`. Checked: with `readStream` re-arming only per parsed event (the `arm()` after `reader.read()`
  moved into the event loop) it fails; source restored.
- `usage.test.ts`, "a job offer's report at 100: the report stays, its summary is read, then the limit
  notice": the live region reads `summary` then `usage.reached`, in that order, and `.report` stays.
  Checked: it fails when the report is not announced (`panel.live.announce(...)` dropped in
  `#readOffer`), when it is not rendered, and when it is hidden on entering `limited` (it asserts
  that no ancestor of `.report` is `hidden`); source restored. The existing case is now "a
  refused job offer's done at 100: the refusal, then limited"; both share a local `offerAt100`.
- `usage.test.ts`, `describe("DayUsage")`, five unit tests: read until the next 00:00 UTC and not at
  or after it; a missing field keeps its value, a response with neither changes nothing; a new day
  starts from nothing; a crossing response is dropped and what is held stays; an older day never
  replaces a newer one. They replace the end-to-end cases below.

**Removed, with the test that still asserts the behaviour.**
- `midnight.test.ts` "a done at 100 sent and read on the same day: limited until 00:00 UTC" →
  `usage.test.ts` "a turn ending at 100: limited, the local hour of 00:00 UTC and the contact link"
  (same notice, plus the link, the disabled input and the gauge).
- `client-midnight.test.ts` "what a response of the new day said stays when an older one, sent before
  00:00 UTC, arrives" → `DayUsage` "a value of an older day never replaces a newer one"; the crossing
  health's wiring (`retryAt`, no budget kept) stays in "health: budget_exhausted with a retryAt …".
- `client.test.ts` "AI_DISCLOSURE is panel.disclosure and the text of docs/08 §8 and docs/06 §10 item
  1" → `disclosure.test.ts` "is panel.disclosure in both languages, as docs/08 §8 and docs/06 §10 give
  it" (exact table row, `en: "…"`), plus identity `AI_DISCLOSURE` = `disclosure.ts`'s in the client test.
- `client.test.ts` "OFFER_DISCLAIMER and TURNSTILE_ACTION" and "OFFER_NOTICE: the texts of docs/09, in
  the future tense" → "AI_DISCLOSURE, OFFER_DISCLAIMER and OFFER_NOTICE are the shared constants"
  (identity) with `packages/shared/test/job-offer.test.ts` (the tables of docs/09, frozen), and
  "TURNSTILE_ACTION". In `job-offer.test.ts`, the two regular expressions on the prefixes of
  `JOB_OFFER_NOTICES` are removed: the same tests compare the rendered notices with the constants.
- `api.test.ts` "Shift+Enter does not send" → `a11y.test.ts` "Enter sends, Shift+Enter inserts a
  newline", which now waits 20 ms before asserting no request, as the removed test did.
- `a11y.test.ts` "the launcher is a button with aria-haspopup and an aria-expanded that toggles" →
  `api.test.ts` "open, close and the launcher keep aria-expanded in sync", which gained the `BUTTON`
  tag and the initial `aria-expanded="false"`.
- `job-offer.test.ts` "the chat view keeps privacy.notice above the input of an empty conversation" →
  `api.test.ts` "privacy.notice with privacy.link above the input in an empty conversation", which
  gained the visit to the job-offer view and back, after which the chat's privacy link is visible.
- `api.test.ts` "in unavailable, the panel opens on its notice" → `lifecycle.test.ts` "health is called
  again when the last result was not ok, before showing the panel", which gained the disabled input.
- `upgrade.test.ts`, the five tests of "an element created by script keeps its behaviour after
  connection" → the same five tests on the upgraded element, which stay. Both mounts set the
  attributes before connection and reach the same callbacks in the same order; what is specific to a
  script-created element is in `lifecycle.test.ts` "attributes" and "disconnect".

**Moved or renamed.**
- `client-transport.test.ts` deleted: the Turnstile case to `turnstile.test.ts` ("removed while the
  script loads"), the concurrent `Session.create` to `session.test.ts`, the replaced global `fetch` to
  `transport.test.ts` ("the global fetch").
- `missing-service-url.test.ts` deleted: its three tests into the "attributes" block of
  `lifecycle.test.ts`.
- `resend.test.ts`: `readServiceUrl` to `service-url.test.ts`, the disclosure to `disclosure.test.ts`.
- `session-state.test.ts` → merged into `session.test.ts` as `describe("Session")`, not renamed: the
  name of its module was taken by the element's session tests, whose subject is the same.
- `turns.test.ts` "a stream silent for 45 s, keepalives included, is dropped" → "a stream silent for
  45 s is dropped".
- `midnight.test.ts` "what a response of the new day said stays when an older turn's done arrives" →
  "a health response received during a turn is kept when that turn's older done arrives, and the
  answer is shown" (same body). It proves the controller records a health answer while a turn is
  in flight (`#applyHealth` calls `receive` before its busy guard), which the `DayUsage` unit test
  cannot see. Checked: it fails with the guard moved above `receive`; source restored.

**Guide tests.** `headless-guide.test.ts`: removed the disclaimer prefix, the `OFFER_NOTICE[lang]` and
"notices the visitor may close" sentences, and the literal storage key (the doc's keys now come from
`storageKey`); "45 seconds" comes from `CLIENT_STREAM_STALL_MS`. `integration-guide.test.ts`: no
longer reads `vite.config.ts`. `client-build.test.ts`: the hand-written `CLIENT_VALUES` and
`CLIENT_TYPES` are gone; the bundles' run-time exports are compared with the values their
declarations declare (the declarations are byte for byte the API reference), and the declarations
test keeps its doc-comment assertions.

**Small things.** `REPORT` no longer exported; `ERROR_CODES` asserted non-empty; the side-effect
import, the `chat` route and its assertion removed from `lifecycle.test.ts` (the disconnect test now
asserts that health was the only request); the discarded `query(...)` removed from `a11y.test.ts`.

**Kept, and why.**
- The midnight files were not cut to the four cases the task names. Each response path dates its
  response by its own send time (chat done, job-offer done, refusal, session, health, in each
  surface), and the `DayUsage` unit test cannot see a path that passes the receive time instead. Kept:
  in `midnight.test.ts` the done at 100, the session response and the health answer during a turn
  next to the refusal and the health;
  in `client-midnight.test.ts` the done at 100, the job offer's done and the session response next to
  the refusal and the health, plus "a response sent and read on the same day is kept until 00:00 UTC",
  the only test of the client's `usage` getter reading at the current time and of its `resetAt`. The
  rule's own cases that left the files: the client's precedence case and the element's same-day case.
- `client-example.test.ts`'s crossing refusal: it tests the reference example's notice and its health
  re-check, not the rule.
- `headless-guide.test.ts`'s restore margin ("within a minute" with `CLIENT_SESSION_RESTORE_MARGIN_MS`
  pinned at 60 000): the only check that the guide's duration follows the constant; it cannot be
  derived. Its file names and `integration-guide.test.ts`'s built-file path: names the build writes
  (listed in `client-build.test.ts`), not prose. `integration-guide.test.ts` "it lists every state": a
  list of the element's states, not prose, and no constant holds them.

**Follow-ups.**
- The build warns that `askfolio-chat.js` is 5 bytes over the validated threshold of
  `size-budget.json` (within the margin). No source changed here; the owner decides whether to raise
  the threshold.
- No widget test covers a crossing response to a job offer (`#readOffer` passes its `sentAt`).
