# 67 — What the service said of a day is kept for the day it was said
**Status:** in-progress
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
2. **A response whose request was sent before a 00:00 UTC and that is read at or after it is read as a response without `visitorShare` and `budget`.** The client cannot tell which day the service spoke of, so it keeps neither field and changes nothing of what it holds (a value of the new day, received meanwhile from another response, stays). Everything else of the response is used as before: a refusal is a refusal with its `limit` and its `retryAfter`, an answer is an answer, health says its `status`.
3. **`Health.retryAt` and the widget's budget reset are the 00:00 UTC that follows the send.** For a health answer that crossed 00:00 UTC that moment is already past, which means what it should: ask health again at the visitor's next action.
4. **A wait after a refusal follows the refusal's `Retry-After`** when it has one, the service's own word; the client's next 00:00 UTC is the fallback without it. The widget already does; the guide's example does not.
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
- **To check, and a task of its own if it is a defect:** a turn admitted before 00:00 UTC and ended after it. `turns.finish` reads the visitor's counter with `visitorSpendRef(ipHash, now)`, where `ipHash` is the hash of admission, made with the salt of the day before, and `now` the day after. Read in `packages/state/convex/turns.ts` and `packages/state/src/rules/`, not run: the share of that `done` would count a counter the visitor's next request, hashed with the new day's salt, does not use. It concerns the service and the state store, not the clients, and rule 2 drops that `done`'s fields in any case.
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
