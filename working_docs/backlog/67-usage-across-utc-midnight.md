# 67 — What the service said of a day is kept for the day it was said
**Status:** done
**Depends on:** 62
**Human required:** yes (the owner's decision of 2026-12-06: a correction in the clients only, dated at the send; the owner validates before the merge)
**Size:** M
## Goal
The headless client and the widget keep the last `visitorShare` and `budget` the service sent, "for the UTC day". Both take that day from the moment the response is **received**. A response the service wrote before 00:00 UTC and the client read after it is therefore kept as a statement about the new day: for up to 24 hours the page shows, and in some paths enforces, a limit that ended at the very moment the response arrived.

After this task, a response whose request left before 00:00 UTC and that is read after it says nothing of the new day, in the headless client and in the widget; and a visitor refused at their limit waits as long as the refusal says. The API contract and the service do not change.

Reported on 2026-12-06 by the review of the first real integration of the headless client 0.2.0 (the owner's portfolio), seen there against a fake service; reproduced the same day in this repository, on `dev` at `e8d2090` (`packages/widget/src` is identical to the tag `v0.2.0`).

## The defect
`packages/widget/src/client.ts`: `#receive(usage, at = Date.now())` stores `#receivedAt`; the `usage` getter says the values are fresh while `now < nextUtcMidnight(#receivedAt)`, and `resetAt` is `nextUtcMidnight(now)`, computed when it is read. `healthOf` computes `retryAt` as `nextUtcMidnight(result.at)`, where `result.at` is `Date.now()` when the health answer arrived (`health.ts`).

`packages/widget/src/lifecycle.ts` has the same logic of its own (`#applyUsage`, `#usageAt`, `#fresh`, `#enterLimit`, `#budgetResetAt`): the widget does not go through `client.ts`, so both are corrected.

`docs/08-widget.md` section 7 specifies it that way ("for the UTC day it received them"), and so do the comments of `Usage` shipped in `askfolio-client.d.ts`: the code follows its specification, and the specification is what misses the case.

### Reproduction
No paid call, no production: the fake services of the tests, with a fake clock (`vi.useFakeTimers({ toFake: ["Date"] })`). A route handler builds the response as the service wrote it, 200 ms before 00:00 UTC, then moves the clock 100 ms past it before the client reads it:

```ts
const MIDNIGHT = Date.UTC(2026, 9, 21);
const SENT = MIDNIGHT - 200;
const RECEIVED = MIDNIGHT + 100;

/** The response as the service wrote it at `SENT`, handed to the client at `RECEIVED`. */
function crossing(response: () => Response): () => Response {
  return () => {
    const made = response();
    vi.setSystemTime(RECEIVED);
    return made;
  };
}

test("the refusal at the visitor's ceiling", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(SENT - 60_000);
  const { client } = makeClient({
    chat: (_call, index) => {
      if (index === 0) return crossing(refusal)(); // 429, limit, visitorShare 100, Retry-After: 1
      throw new TypeError("fetch failed");
    },
  });
  await client.connect();
  vi.setSystemTime(SENT);
  const refused = await client.sendMessage({ scope: "all", message: "Hi" });
  // error: { kind: "http", code: "rate_limited", limit: "visitor_daily_budget", retryAfter: 1 }
  expect(client.usage.visitorShare).toBeNull(); // fails: 100
  vi.setSystemTime(MIDNIGHT + 12 * 3_600_000);
  await client.sendMessage({ scope: "all", message: "Hi" }); // { kind: "network" }
  expect(client.usage.visitorShare).toBeNull(); // fails: still 100
  await client.health();
  expect(client.usage.visitorShare).toBeNull(); // fails: still 100, health carries no share
});
```

The same technique was run for each place a share or a budget travels, in the client (`makeClient` of `test/client-helpers.ts`) and in the widget (`stubFetch` and `mount` of `test/helpers.ts`). The file was temporary and is not in the repository: this task writes the tests again.

| Response that crosses 00:00 UTC | Headless client, observed | Widget, observed |
|---|---|---|
| `429 rate_limited` with `limit: "visitor_daily_budget"`, `visitorShare: 100`, `Retry-After: 1` | `error.retryAfter` is 1, which is right. `usage.visitorShare` is 100 and `usage.budget` is the refusal's. Twelve hours later, after a turn that failed with `network` and after a `health()`, the share is still 100. | The state is `limited` for one second (the widget follows `Retry-After`), then `idle`: the notice is right. The gauge still shows 100 % twelve hours into the new day. |
| `done` with `visitorShare: 100` | The turn succeeds; `usage.visitorShare` is 100 (and `budget` `exhausted` when the event said so) for the new day. | The state is `limited` and the timer of the notice is armed for 86 400 000 ms: sending is closed for the whole new day. |
| `201` of `POST /v1/sessions` with `visitorShare: 80`, `budget: "near_limit"` | Both kept for the new day. | Not run. Read in the code: `#applyUsage(this.#session.usage)` dates it the same way. |
| `GET /v1/health` with `budget: "exhausted"` | `status` is `budget_exhausted`, `retryAt` is 86 399 900 ms away, `usage.budget` is `exhausted` for the new day. | Not run. Read in the code: `#budgetResetAt = nextUtcMidnight(result.at)`, and `#needsRecheck` waits for it. |

### What a visitor sees
- **A site that follows the guide's example** (`examples/portfolio-demo/headless/askfolio-assistant.js`, `docs/14-headless-client.md` section 3.2). On the refusal, `fail` calls `reached()`, which blocks until `client.usage.resetAt`: the next 00:00 UTC, a day too late, while the refusal's `retryAfter` said one second. `recheck()` asks health again only once `blocked.until` has passed, so the notice stays until the page is loaded again. The text of the notice is not wrong to the eye: `hour(resetAt)` writes hours and minutes only, and 00:00 UTC is the same local hour every day.
- **The same site, once past the notice** (the owner's portfolio now takes `retryAfter` when the refusal has one). The share of 100 stays in `client.usage` until a response of the service carries another. Health carries none. If the next turn fails before any response (`network`), or drops before its `done`, the example's `afterTurn()` reads 100 and blocks again until the next 00:00 UTC.
- **The widget.** On the refusal its notice is right (it follows `Retry-After`) and only the gauge is wrong, at 100 % until the next answer. On a `done` at 100 it is wrong for the whole day: `#enterLimit` closes sending until the next 00:00 UTC.
- **Either one, on health.** An `exhausted` answer that crosses 00:00 UTC keeps the chat closed for a day, and neither asks health again before then.

### How far it goes
- The window is the delivery time of one response around 00:00 UTC, for a visitor at 100 % or a service near or at its budget: narrow. Both the client and the widget keep these values in memory only, so a page load ends it. The severity is low.
- A `done` is not exposed for the whole length of its turn. The service computes the share of a `done` in `turns.finish`, with the time the turn ends (`packages/state/convex/turns.ts`): a turn that ends after 00:00 UTC reports a count of the new day. The exposed `done` is one written before 00:00 UTC and read after, or one whose record failed (the share is then the one at admission, `docs/03` section 2.2) on a turn that began the day before.

## What the service gives a client to date a response
- **`Retry-After`** (exposed through CORS, `docs/03` section 3). On the refusal at the visitor's ceiling and on `503 budget_exhausted` it runs to 00:00 UTC, in whole seconds rounded up, at least 1 (`retryAfterSeconds` in `packages/state/src/rules/windows.ts`). A quota's refusal also carries the share and the budget, but its `Retry-After` runs to the quota's own reset (the hour, or the session's expiry): it does not date the day.
- **The `Date` header.** Node's HTTP server sends it by default and nothing in `packages/service/src` turns it off; not checked on a running service nor behind Fly's proxy. A page may not read it across origins: `Access-Control-Expose-Headers` is `Retry-After` alone (`packages/service/src/cors.ts`). It has a resolution of one second, and on a stream it dates the opening of the stream, not the `done` event.
- **No field of the bodies.** `SessionResponse.expiresAt` is a moment, but the session's lifetime is not in the response, so the moment it was written cannot be derived. `DoneEvent` and `HealthResponse` carry no time.

So nothing the contract carries today dates a `done`, a session response or a health answer. The client does know one thing the service cannot contradict: when it sent the request.

## The owner's decision (2026-12-06)
The correction is made in the clients only, with one rule, and the contract does not change.

1. **What a response says of the day's limits is dated by the moment its request was sent**, by the visitor's clock: the `GET /v1/health`, the `POST /v1/sessions` (the request, not the Turnstile challenge before it), the `POST` that a refusal answers, and for a `done` the `POST` that opened its stream.
2. **A response whose request was sent before a 00:00 UTC and that is read at or after it is read as a response without `visitorShare` and `budget`.** The client cannot tell which day the service spoke of, so it keeps neither field and changes nothing of what it holds (a value of the new day, received meanwhile from another response, stays). Everything else of the response is used as before: a refusal is a refusal with its `limit` and its `retryAfter`, an answer is an answer, and the `Health` that `health()` returns says what that answer said, its `status` and its `budget`: it is the record of one answer, and only what the client keeps for the day (`client.usage`, the widget's gauge and lines) drops the field.
3. **`Health.retryAt` and the widget's budget reset are the 00:00 UTC that follows the send.** For a health answer that crossed 00:00 UTC that moment is already past, which means what it should: ask health again at the visitor's next action.
4. **A wait after a refusal follows the refusal's `Retry-After`** when it has one, the service's own word; the client's next 00:00 UTC is the fallback without it in the guide's example, which did not follow it. The widget already follows it, and keeps its own fallbacks without it (60 seconds for a `429`), which the service never needs: it always sends the header on these refusals.
5. **`Usage.resetAt` keeps its meaning**: the next 00:00 UTC, computed when it is read.

The rule errs on the harmless side. A response dropped by rule 2 costs a gauge or a near-limit line that does not show until the service speaks again; a stale value kept costs the visitor a day.

### What the decision leaves, knowingly
- **A turn that runs across 00:00 UTC shows no share afterwards**, though its `done` counts the new day: nothing is shown until the next response. Accepted.
- **A visitor's clock that disagrees with the service's.** The clients still decide which UTC day it is from the visitor's clock. A clock some minutes fast dates a `done` at 100 of the last minutes of the day as the new day's, and the widget then closes sending until the next 00:00 UTC; a page load ends it. Not reproduced, rarer than the case corrected here, and only a word of the service about the day could correct it (below).

### Considered and not chosen
- **`Retry-After` alone.** It corrects the refusal and nothing else: the `done` at 100 that closes the widget for a day, the session response and health stay exposed.
- **A field of the contract that says which day the service speaks of** (the moment the day ends, or the day itself, next to `visitorShare` and `budget`). It is the complete correction, the disagreeing clock included, and it changes `docs/03` sections 2.2, 4.1, 8.2 and 9, the schemas of `@askfolio/shared`, the service, and the minor number, the day after 0.2.0 was released, for a defect of low severity. Kept for the day the contract of these fields moves for another reason; a client corrected by this task would read such a field in place of its own dating.
- **Exposing `Date` through CORS.** It cannot date a `done`, depends on the proxy in front of the service, and is one second coarse.

## Governing documents
- `docs/03-api-contract.md` sections 1, 2, 2.2, 3, 4.1, 8.2, 9, 10 (read, not changed); D31 (`docs/decisions/D31-spend-ceiling-per-visitor.md`)
- `docs/08-widget.md` section 7 (the states `limited` and `budget-exhausted`, "The visitor's share and the service's budget"), section 12 (the size budget)
- `docs/14-headless-client.md` sections 3.2, 3.3, 5, 10.1; D22
- `AGENTS.md`: rule 1, "Shared contracts" (the declarations of `client.ts`), "Version and releases" (a correction stays on the patch number), "How to make a change"
- Task 62 (`62-spend-ceiling-per-visitor.md`), which introduced the fields and their reading
## Scope
### In
- **The rule, once, for both clients.** The dating of `visitorShare` and `budget` is written twice today (`client.ts`, `lifecycle.ts`). Put the rule where both use it, a client module (`stream.ts` already holds `readUsage`, or a module of its own): it then imports only other client modules and zod-free values of `@askfolio/shared`, touches no DOM at import, and a new module is added to the list of `test/client-boundary.test.ts`.
- **The moment of the send reaches the code that keeps the values.** `checkHealth` (`health.ts`) returns the arrival only (`at`); `post` (`stream.ts`) and `Session.create` (`session.ts`) return none. Each gives the moment its `fetch` was called, or the caller takes it just before: a moment taken earlier than the `fetch` is acceptable (it only drops more), one taken later is not.
- **`packages/widget/src/client.ts`**: `health()`, the session creation, the refusals (`#errorOf`) and the `done` of a message and of a job offer follow rules 1 to 3. The comment of `limit` on an `http` error says "`usage.visitorShare` is 100": it says when that holds. The comments of `Usage` and of `Health.retryAt` say the rule.
- **`packages/widget/src/lifecycle.ts`**: `#applyHealth`, `#createSession`, `#applyFailure`, both `done` paths, `#budgetResetAt` and `#needsRecheck` follow the same rules. Check in the running widget that a `budget-exhausted` state entered from a health answer that crossed 00:00 UTC does ask health again at the visitor's next action.
- **The guide's example** (`examples/portfolio-demo/headless/askfolio-assistant.js`, and section 3.2 of `docs/14`, which is the same text): on a refusal with `limit`, `reached` blocks until the refusal's `retryAfter` when it has one, as `closed` already does for `budget_exhausted`, and until `client.usage.resetAt` without it or when the limit was learnt from a `done`.
- **The documents**: `docs/08` section 7 ("for the UTC day it received them", the hour of the notices); `docs/14` section 3.3 (the paragraph "The visitor's share and the service's budget", the row of `rate_limited` with `limit`), section 5 (the paragraph on `client.usage`), section 10.1 (the declarations, identical to the built `askfolio-client.d.ts`). `docs/03` does not change. A line in the entry 0.2.1 of `CHANGELOG.md`: what was wrong, and that a site built on the guide's example should take the refusal's `retryAfter` as the new example does.
- **Tests** in `packages/widget/test/`, with the technique of the reproduction:
  - each row of the table, for the client and for the widget, the two rows not run for the widget included;
  - a failed turn (`network`) and a `health()` after a refusal that crossed 00:00 UTC leave no share;
  - a value of the new day held when a crossing response arrives is kept (rule 2);
  - the waits, not only the getters: the widget's `limited` timer and its budget reset, `Health.retryAt`, and in the example (`client-example.test.ts`) a notice that ends with the refusal's `retryAfter`, then no second block after a failed turn;
  - a response sent and read on the same day behaves as today, the existing tests unchanged.
- The entries of `size-budget.json` if the sizes move.
### Out (explicitly deferred to which task)
- Any change of `docs/03`, of `@askfolio/shared`, of the service or of the state store: the field of the contract is not chosen (above).
- The visitor's clock that disagrees with the service's: left, as the decision says.
- The owner's portfolio: it already takes `retryAfter`; replacing its client files is the owner's step after a release.
- Persisting the share or the budget across page loads: not planned.
- **Known, negligible, no follow-up** (the owner's decision of 2026-12-07): a turn admitted before 00:00 UTC and ended after it keeps the IP hash of its admission, made with the salt of the day before, so what it spends after 00:00 UTC is not counted in the visitor's ceiling of the new day. It is bounded by the end of one turn, in the visitor's favour, and the service's daily budget counts it (`insertSpend` records by day, not by visitor). Read in `packages/state/convex/`, not run. Rule 2 drops that `done`'s fields in the clients.
## Deliverables
The correction in both clients, the example and the guide, the documents, the tests, the changelog line, execution notes.
## Acceptance criteria
1. The new tests that describe the defect fail on the code before the correction and pass after it, for the four rows of the table in the client and in the widget; the notes give the failing run.
2. After a response that crossed 00:00 UTC, `client.usage.visitorShare` and `client.usage.budget` hold nothing of that response, at once and after a failed turn or a health check; the widget shows no gauge from it and does not enter `limited` from a `done` of it.
3. A health answer that crossed 00:00 UTC gives a `retryAt`, and a widget budget reset, that is not in the future.
4. The example blocks a visitor refused at their limit until the refusal's `retryAfter` when there is one, and the guide says so. The example and section 3.2, the declarations and section 10.1 stay identical (their tests pass).
5. The existing tests of the widget pass unchanged, except any that asserts the old dating: each one changed is named in the notes, with the reason.
6. Rule 1 holds: no request at load, no throw, no rejected promise. No change outside `packages/widget/`, `examples/portfolio-demo/headless/`, `docs/08`, `docs/14`, `CHANGELOG.md` and this backlog. The version stays 0.2.1.
7. No automated test calls a provider, Turnstile or a deployment.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
## Notes for the implementer
- The reproduction ran with `node scripts/container.mjs pnpm --filter @askfolio/widget exec vitest run test/<file>`: six tests, fourteen failed assertions, the values of the table.
- The widget's timer of `limited` and the example's `blocked.until` are armed once: correcting what a getter says does not shorten a wait already armed from a stale value. This is why the tests cover the waits.
- `Retry-After` is rounded up to a whole second and is at least 1, and a response takes time to arrive: reception plus `Retry-After` is the end of the wait to within about a second, late rather than early. A visitor allowed to send a second too early is refused once more with a `Retry-After` of 1.
- Responses may be read in another order than their requests were sent (a health check during a turn). The date kept only says which UTC day the values are of: do not let an older send move it back across a 00:00 UTC, and do not let a dropped response erase what a later one said.
- A session's creation may wait on an interactive Turnstile challenge for minutes: date the `POST`, or accept that a challenge that crosses 00:00 UTC drops the session response's fields.
- After the correction, `afterTurn()` of the example reads 100 only from a response of the same day, which is a true limit: it needs no guard of its own. Say so in the notes if the tests show otherwise.
## Execution notes
Done on 2026-12-06 on `backlog/67-usage-across-utc-midnight`: the implementation is commit `6740197`, the arbiter's corrections after each review are `cbcd9f5` and `be89053` (see "Review and arbitration" at the end of these notes, which corrects three statements below). The owner validated the task on 2026-12-07, and it was merged into `dev` that day.

**What was done**
- **The rule, once.** A new client module `packages/widget/src/usage.ts` holds `nextUtcMidnight` and `DayUsage`, the one place that dates the share and the budget. `receive(usage, sentAt, now)` drops a response when `now >= nextUtcMidnight(sentAt)` (rule 2), clears what is held only when a response of a later day arrives, and never moves what is held back to an older day (a send before the held day's start is always a crossing, so the one test covers both cases). `read(now)` returns nothing once the held day has ended. Both `client.ts` and `lifecycle.ts` use it. Their own copies (`#receive`/`#receivedAt`, `#applyUsage`/`#fresh`/`#usageAt`, and the two local `nextUtcMidnight`) are removed. The module is added to `CLIENT_MODULES` in `test/client-boundary.test.ts`.
- **The moment of the send reaches the code that keeps the values**, without changing `stream.ts`:
  - health: `checkHealth` takes `sentAt` just before its `fetch` and returns it in `HealthResult.sentAt`;
  - session: `Session` records `sentAt` just before its `POST /v1/sessions`, after the Turnstile challenge, and exposes it as `session.sentAt`. It dates both the session response and a refusal of that request;
  - a refusal and a `done`: the caller takes `Date.now()` just before `post`/`postJson`. In the client that happens inside `#postWithSession`, for each attempt, resend included, and the moment is returned with the response. In the widget it happens in `#runTurn`/`#runOffer`, and is passed to `#turnFailure`/`#offerFailure` → `#applyFailure`, and to `#readTurn`/`#readOffer`.
- **`client.ts`**: `health()`, the session creation, `#errorOf` and both `done` paths call `DayUsage.receive` with the send. `Health.retryAt` is `nextUtcMidnight(result.sentAt)`. The comments of `Usage`, `Health.retryAt` and the `limit` of an `http` error state the rule. `usage` reads `DayUsage.read`, and `resetAt` is unchanged (rule 5).
- **`lifecycle.ts`**: `#applyHealth`, `#createSession`, `#applyFailure` and both `done` paths call `receive` with the send. `#budgetResetAt` is `nextUtcMidnight(result.sentAt)`. `#needsRecheck` falls back on `health.sentAt`. `#enterLimit`, the notice and the gauge read `DayUsage.read()`. A `503 budget_exhausted` without `Retry-After` resets at the 00:00 UTC after its request (rule 4 fallback, dated as rule 3 asks). With `Retry-After`, the widget follows it as before.
- **The example** (`askfolio-assistant.js`, and §3.2 of `docs/14`, copied from it): `reached(until = client.usage.resetAt)`. `fail` passes `Date.now() + retryAfter * 1000` on a refusal with `limit` and a `retryAfter`, and `afterTurn` keeps `resetAt`. The notice's text gives the local hour of `until`, the moment it blocks until (changed after the first review; the implementation first kept the hour of `client.usage.resetAt`).
- **Documents**: `docs/08` §7 (the rows `limited` and `budget-exhausted`, the paragraph "The visitor's share and the service's budget", the bullet "The hour"). `docs/14` §3.3 (the paragraph on the share and the budget, the row `rate_limited` with `limit`), §5 (the paragraph on `client.usage`, and when to call `health()` again), §10.1 (replaced by the built `askfolio-client.d.ts`). `docs/03` is not changed. `CHANGELOG.md`: one line in the 0.2.1 entry.
- **Tests**: `test/client-midnight.test.ts` (client, node, 7 tests), `test/midnight.test.ts` (widget, 6 tests), and one test added at the end of `test/client-example.test.ts`. All use the reproduction's technique: a fake `Date` moved from `SENT` = 00:00 UTC − 200 ms to `RECEIVED` = + 100 ms inside the fake service's route handler. Coverage:
  - the four rows of the table, in the client and in the widget; the client's `done` row also runs for a job offer;
  - in the client, a failed turn (`network`) and a `health()` after the crossing refusal;
  - a value of the new day held when a crossing response arrives is kept: in the client, a health sent before 00:00 UTC that answers after a turn of the new day; in the widget, a turn sent before 00:00 UTC whose `done` arrives after a health check of the new day;
  - the waits: the widget's `limited` lasts the refusal's one second and then returns to `idle`; a crossing `done` arms no `limited`; a crossing health answer is checked again at the next `open()` (this covers the "check in the running widget" of the scope, run in happy-dom on the real element, not in a browser); `Health.retryAt` ≤ now; in the example, the notice is lifted once `retryAfter` has passed (a focus asks health again) and a failed turn afterwards blocks nothing;
  - one same-day control each in the client and in the widget.
- `size-budget.json`: one entry appended (37881 bytes after the review's corrections; 37882 when first measured).

**Decisions taken**
- `stream.ts`'s `Failure` and `Outcome` are not changed: the moment travels beside them. Putting `sentAt` on every `http` failure would have changed an existing equality assertion (`test/session-state.test.ts`, "a refused token is an http failure") that has nothing to do with dating.
- `Health.budget`, the value `health()` returns, still reports what that answer said, as `status` does ("health says its `status`", rule 2). Only `client.usage` drops it. Acceptance criterion 2 concerns `client.usage`.
- The session is dated at its `POST`, after the challenge (the notes' first option).
- `afterTurn()` of the example needs no guard of its own: the example test ends with a failed turn after the lifted notice, and it blocks nothing.

**Red evidence** (the new tests on the code before the correction, with only the test files added): `node scripts/container.mjs pnpm --filter @askfolio/widget exec vitest run test/client-midnight.test.ts test/midnight.test.ts test/client-example.test.ts`, exit 1, `Tests 12 failed | 31 passed (43)`. The 12 failures are all the new defect tests. The 2 same-day controls and the 29 existing example tests passed.
- client, the refusal: `expected { visitorShare: 100, …(2) } to deeply equal { visitorShare: null, …(2) }` (`client-midnight.test.ts:88`);
- client, `done` at 100 and the job offer's `done`: `expected { visitorShare: 100, …(2) } to match object { visitorShare: null, budget: null }` (lines 112 and 142);
- client, the session: `expected { visitorShare: 80, …(2) } to match object { visitorShare: null, budget: null }` (line 154);
- client, health: `expected { status: 'budget_exhausted', …(4) } to match object { status: 'budget_exhausted', … }`, because `retryAt` was `MIDNIGHT + 86 400 000` (line 163);
- client, the new-day value kept: the same mismatch on `retryAt` (line 191);
- widget, the refusal: gauge shown (`expected true to be false`, `midnight.test.ts:95`);
- widget, `done` at 100: `expected 'limited' to be 'idle'` (line 112);
- widget, the session: gauge shown (line 130);
- widget, health: `expected [ { path: '/v1/health', …(6) } ] to have a length of 2 but got 1` (line 146);
- widget, the new-day value kept: `expected 'limited' to be 'idle'` (line 176);
- example: `#askfolio-usage` shown at 100 % after the crossing refusal (`expected false to be true`, `client-example.test.ts:1117`).

After the client and widget fix and before the example was changed, the example test still failed: the notice stayed after `retryAfter` (`expected 'You have reached your limit for today…' to be null`). It passed once the example was changed.

**Verification**: `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'`, exit 0.
- Tests: shared 391/391 (18 files), state 321/321 (10 files), widget 458/458 (33 files: 444 before plus 14 new), cli 891/891 (37 files), service 951/951 (69 files).
- Lint printed one warning that predates this task: an unused `resetAt` in `drawUsage` of the example (and so in §3.2). The second review's correction uses that value (`dayLine(budget, resetAt)`), and lint now prints none.

**Sizes** (gzipped, before → after): `askfolio-chat.js` 37785 → 37881 bytes (+96; threshold entry appended, the build now reports the threshold 37881; 37882 before the review's corrections), `askfolio-client.js` 10136 → 10218 bytes (+82, not checked against a threshold), `askfolio-markdown.js` 16418, unchanged.

**Existing tests changed**: none of their assertions. `test/client-boundary.test.ts` gains `"usage"` in its list of client modules, as the scope requires. `test/client-example.test.ts` gains one test at its end, and its existing tests are untouched.

**Left open**
- No manual check in a real browser. The widget's recheck after a crossing health answer is shown by `midnight.test.ts` on the real element in happy-dom.

**Review and arbitration** (2026-12-06). Implementer: Claude Opus 5.5 (high), one pass. Independent reviewer: GPT-6.2 Astra (high), one session, two passes; it wrote nothing. Arbiter: the supervising agent (Claude Fable 5.2), which wrote this task and made the corrections below itself, none being worth a pass of the implementer. After each set of corrections: `pnpm lint`, `pnpm typecheck`, `pnpm build` and the full `pnpm test` in the development container, green (2,612 tests: shared 391, state 321, widget 458, cli 891, service 951), lint without a warning.

First pass, on `6740197`, five findings:
1. *`health()` still returns the `budget` of an answer that crossed 00:00 UTC.* Kept, by a ruling on an ambiguous sentence of this task (rule 2 said only "health says its `status`"): the `Health` that `health()` returns is the record of one answer and says what it said, `status` and `budget`; only what is kept for the day drops the field. Rule 2 now says so, the comment of `Health.budget` says so and sends the integrator to `usage`, and the health test asserts the returned `budget`. It was the one judgement call of this task; the owner confirmed it on 2026-12-07 (below).
2. *The share and the wait read the clock twice (`#enterLimit`; `afterTurn()` then `reached()` in the example): a 00:00 UTC between the two reads still armed a day's wait.* A window of microseconds that predates the task. Fixed: one reading in each.
3. *Refusals without `Retry-After` fall back differently (60 seconds in the widget for a `429`, one hour in the example for `budget_exhausted`).* No change: the service always sends the header on these refusals (`docs/03` section 2), the fallbacks predate the task and err on the short side. Rule 4 now says its "next 00:00 UTC" fallback is the example's for the visitor's limit.
4. *The example's limit notice blocked until `retryAfter` but wrote the hour of `client.usage.resetAt`: an hour off on the two days a year the local offset changes.* Fixed: `reached(until)` writes `hour(until)`.
5. *The guides said a crossing response "leaves nothing" in `client.usage` and "shows no gauge and no line", where a value of the new day already held stays.* Fixed: "adds nothing", "brings no gauge and no line of its own".

Second pass, on `cbcd9f5`: the fixes confirmed (the widget's wait in the two-reads case is 1,000 ms where it was 86,400,000), no regression, five smaller findings:
1. *`closed(health.retryAt)` writes the hour of `client.usage.resetAt`: the same hour's difference on a day the local offset changes, for a health answer that crossed 00:00 UTC.* Not changed: `closed` also receives one-hour fallbacks whose hour must not be written, so the fix would add a case to an example integrators copy, for a text an hour off twice a year in a window of milliseconds. Left as a follow-up.
2. *The example's budget line read `client.usage` twice (`drawUsage()` or `afterTurn()`, then `dayLine()`).* Fixed: `dayLine(budget, resetAt)` takes its caller's reading, which also uses the `resetAt` lint reported unused.
3. *The new comment of `Health.budget` said "null when the service is unreachable", which misses `unavailable` with `no_snapshot`.* Fixed: "null with `unavailable`, whatever its reason".
4. *`docs/14` section 3.3: "a second or a few" overstates what a crossing refusal carries; "A response without a share shows no gauge" is loose when a share is already held.* The first is fixed (the number is gone). The second sentence predates the task and speaks of a service that sends no share: left.
5. *The example test's expected hour passed with either implementation; these notes described the old notice hour and a size one byte off.* Fixed: the test expects the hour of `RECEIVED + 1000`, the notes and the size entry are corrected.

The arbiter's own reading of the whole diff, once the reviews were processed, found nothing more.

**The owner's validation (2026-12-07)**
- **`Health.budget` across 00:00 UTC** (first pass, finding 1) stays as the answer said it. Returning `null` there was considered and not chosen: `status` comes from the same field, so the object would say `budget_exhausted` with an unknown budget, `null` would mean two things, and the case is a near-limit line that blocks nothing, for a site that reads `health.budget` rather than `client.usage`, within milliseconds of 00:00 UTC.
- No check in a real browser was made: the widget and the example were run in happy-dom, against fake services.

**Follow-ups, not done**
- `closed()` in the example writes the hour of `client.usage.resetAt` whatever its deadline (second pass, finding 1).
- The widget's waits without `Retry-After` (first pass, finding 3), should the service ever omit the header.
- None from what the decision leaves: the owner judged the visitor's clock that disagrees with the service's insignificant, and the turn across 00:00 UTC on the service's side negligible (see "Out"), on 2026-12-07.

**Pushed to production and released on 2026-12-08, as 0.2.1**, with the owner's approval after the dry run (`docs/12-operator-guide.md` sections 8 and 8.1).
- Pushed to `dev` and `main` by the owner on 2026-12-07 (merge commit `3c443ad`); the workflow `checks.yml` was green on both, its two jobs.
- The CLI and the generic image `askfolio:0.2.1` built on the host from `3c443ad`. The dry run: six projects unchanged, snapshot `20261129T200801Z`, 9.1 MiB, "base image revision changed since the last push" (`55d5bda` to `3c443ad`). No evaluation was needed: no prompt, rubric or model changed since `v0.2.0`, and the service's code is that of 0.2.0 but for its version number.
- `askfolio push --target fly:redacted-fly-app`: the Convex functions, then the owner image, then health. `GET /v1/health` answers version 0.2.1, the same snapshot, `budget: "ok"`, `state: "ok"`.
- The tag `v0.2.1` on `3c443ad`; the workflow `release.yml` published the release `Askfolio 0.2.1` (not a draft) with its eight files. The repository then moved to 0.2.2 (`540d1e2`).
- Left to the owner: replacing the client files of the portfolio with those of the release `v0.2.1`. Its own handling of the refusal's `retryAfter` already covers the reported case meanwhile.
