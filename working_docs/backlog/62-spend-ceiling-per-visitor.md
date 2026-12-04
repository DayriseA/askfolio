# 62 — A spend ceiling per visitor, shown as a share used
**Status:** in-progress
**Depends on:** 64
**Human required:** yes (the discussion with the owner took place on 2026-12-04, its decisions are below; a production push needs the owner's explicit approval, and the owner's own portfolio draws its interface itself)
**Size:** L
## Goal
The owner's idea of 2026-12-01, during the discussion of task 43 (D29). The cost guard that fits the product is a budget per visitor and per day, in USD: one visitor can spend up to it and no more, whatever the depth of each question. Today one determined visitor can spend the whole daily budget and close the service for everyone until 00:00 UTC (D29, "Negative"). With a ceiling per visitor, the daily budget can rise so that several visitors of the same day are served.

The visitor does not see dollars. The interface shows the share of their own ceiling they have used, as a discreet gauge from 50 percent on, and a message at 100 percent with the hour the count starts again. A second, separate limit stays above: the daily budget of the whole service. The interface warns when it is close.

## What exists
- The service records the cost of every turn (`spend_ledger`, `daily_spend`) and knows a visitor by the hash of the IP address, salted per UTC day (`docs/05-agent-runtime.md` section 8, `docs/06-security-and-abuse.md` section 9).
- Quotas count messages, per session and per IP hash; none counts money.
- The admission rule of the daily budget and its three zones (task 63); the money comparisons of `packages/shared/src/money.ts`.
- `GET /v1/health` reports `budget` as `"ok"` or `"exhausted"`, never an amount.
- The widget keeps its session in memory: a page load opens a new session. So a ceiling per session would start again at every reload.

## The owner's decisions (2026-12-04)
1. **Who a visitor is.** The IP hash of the UTC day. Two people behind one address share a ceiling; a visitor who changes network gets a new one; the daily budget stays the net above.
2. **The values.** Defaults of the repository: 1.00 USD per visitor and per UTC day, and the daily budget moves from 2.00 to 4.00 USD. The owner's deployment: 1.50 USD per visitor, 6.00 USD per day, the provider key's limit at 7 USD (set by the owner on 2026-12-04). The guidance for an operator: keep the ceiling per visitor at a quarter of the daily budget or less, raise the budget before the ceiling, and keep the provider key's limit above the daily budget, since the turns in flight when the budget cuts off can overshoot it (D29). Raising the default daily budget is the owner's decision under `AGENTS.md` rule 12; its reason: one visitor is now bounded by their own ceiling, so the day's budget serves several visitors instead of protecting against one.
3. **What the gauge shows.** Only the visitor's own share: what they spent today over their ceiling, a whole percentage, never an amount. It is not what remains for them: the ceiling is a limit, not a reserve, and the daily budget can close the day whatever a visitor's share. The service's budget is not mixed into the gauge: it would move without the visitor doing anything, it would tell every visitor how much the site is used, and a discreet gauge cannot explain it.
4. **The interface.** Nothing below 50 percent. From 50 percent, a discreet gauge. At 100 percent, a message that says the visitor reached their limit for today and when it starts again, in the visitor's local time, with the contact link as for the other limits. The count starts again at 00:00 UTC, with the day of the daily budget and of the IP salt.
5. **The service's daily budget, seen by a visitor.** Three states instead of two: fine, close to the limit (from 75 percent of the daily budget), exhausted. Close to the limit shows one discreet line, for example "The assistant is close to its daily limit and may pause until HH:MM." No second gauge, no percentage of the service's budget, nothing that needs a pointer to hover: many visitors are on a phone. The existing message of the exhausted state gains the hour too.
6. **No reservation per visitor.** A turn is admitted while the visitor's recorded spend of the day is below their ceiling. The last turn may pass it by the cost of one turn; the share shown stops at 100.
7. **A job-offer analysis counts** in the same share: it is the dearest request.
8. **The quotas in messages are unchanged.** They stop scripts that send cheap messages, and are far above a person's use.

## Governing documents
- `docs/03-api-contract.md` (the session response, the `done` event, health, the error codes, the limits table); `docs/05-agent-runtime.md` sections 8 and 9; `docs/06-security-and-abuse.md` sections 4 (T2), 9 (what is stored, for how long) and 10 (the notices); `docs/08-widget.md` (states, copy, accessibility, the size budget of section 12); `docs/09-job-offer-analysis.md`; `docs/10-configuration-reference.md` (the variables, section 5: the bound on cost); `docs/12-operator-guide.md`; `docs/13-integration-guide.md`; `docs/14-headless-client.md` (what the site owns, the reference example)
- D7, D19, D20, D22, D29, D30 (the version rule: this task changes behaviour, a default and the API; the repository already states 0.2.0, above the last release, so the number does not move and the lines go into the entry `## 0.2.0` of `CHANGELOG.md`)
- `AGENTS.md` rules 11 (limits in `@askfolio/shared`), 12 (cost ceilings), 16 (a change of `docs/02` needs a record), 17 (every Convex function behind the service secret)
## Scope
### In
- **The variable** `ASKFOLIO_VISITOR_DAILY_BUDGET_USD`, default `1.00`, greater than zero, in `@askfolio/shared` with its reason; the default of `ASKFOLIO_DAILY_BUDGET_USD` at `4.00`. A deployment that wants no ceiling per visitor sets it to its daily budget's value; say so where the variable is documented. `deploy/fly.toml.example`, `deploy/.env.example` and the examples of `docs/10` follow.
- **The counter**: the visitor's spend of the UTC day, keyed by the IP hash, in the state store: the `StateStore` interface, both implementations, the conformance suite, the Convex schema and functions. It is updated in the same mutation that records a turn's cost, and read by the admission check. Its rows are deleted with their day, like the other rows keyed by an IP hash; `docs/06` section 9 says what is stored and for how long. In degraded mode the counter lives in memory, and what memory recorded is replayed on recovery like the rest.
- **Admission**, for chat turns, job-offer analyses and session creations: refused when the visitor's recorded spend reached their ceiling (decision 6; compare money with the helpers of `money.ts`). The order of the checks with the quotas and the daily budget is yours to choose and to write down: a visitor at their own ceiling on a day that is also closed must not be told something false.
- **The refusal a client receives.** A client written before this task must still behave sensibly: the widget and the headless client of the tag `v0.1.0` are in use (the owner's portfolio pins a client of 2026-11-17). Prefer what they already handle: `429 rate_limited` with `Retry-After` until 00:00 UTC, plus an additive field that says which limit was reached. A new error code is a contract change to justify against that.
- **The share and the budget's state, in what clients read.** The visitor's share (a whole percentage, 0 to 100, never an amount) in the session response, in the `done` event of every turn (chat and job offer) and with the refusal. The service's budget state, with its third value, where the clients learn the budget today (health) and in the same responses, so that an open conversation learns it too. **Additive fields only**: `packages/widget/src/health.ts` accepts `budget` only as `"ok"` or `"exhausted"`, so a third value of that field would make every existing client show the service as unavailable. The new state travels in a new field. The 75 percent threshold is a constant of `@askfolio/shared`.
- **The widget**: the gauge (hidden below 50, never colour alone, a text alternative a screen reader announces without interrupting at each turn), the message at 100 with the hour in the visitor's local time and the contact link, the line of the close-to-the-limit state, the hour in the exhausted state's message; English and French copy; theming tokens if the gauge needs one. The size budget of `docs/08` section 12 holds (the build is at 36,784 bytes gzipped for a limit of 38,841): if the gauge does not fit, report it with the numbers, do not raise the limit yourself.
- **The headless client**: the share and the budget's state in its API and its type declarations; `docs/14` says what the site draws and owns (the gauge, the two messages, the hour), and the reference example of `examples/portfolio-demo/headless/` draws them, since the guide's example is that page.
- **D31**: a spend ceiling per visitor and per day; it amends D7 and D29 (the consequence "until the spend ceiling per visitor exists"). It says what the gauge is and is not (decision 3), the two limits and their messages, the values and the guidance of decision 2, and that D29's rule on answers is unchanged: the model is told nothing of a share and its answers say nothing of a budget; the interface shows the share. Index row; D7 and D29 get only their status line.
- **The documents** listed under "Governing documents", `docs/02` where its glossary or its flow names the limits, `docs/10` section 5 (the worst visitor is now bounded by their ceiling plus the turns in flight; the worst day and the worst month with the new default), `CHANGELOG.md` (entry `## 0.2.0`: what an integrator must draw or may ignore, what an operator may set; its line "No change of behaviour" goes).
- **Tests**: the rules, the conformance suite of both stores, admission on the three routes, degraded mode and its replay, the API shapes, a client of the former shape reading the new responses (unknown fields ignored, the refusal handled as a quota), the widget's states and copy, the headless client. No real provider.
### Out (explicitly deferred to which task)
- The system prompt, the job-offer prompt, the rubric: unchanged, so no paid evaluation and no new built-in eval case. The ceiling is an admission rule, covered by tests.
- The quotas in messages, the reservation of a turn, the spend net of one question, the degraded fraction: unchanged.
- The owner's deployment (`fly.toml` of the owner's workspace: 1.50 and 6.00) and the production push: with the owner, after the merge.
- The owner's portfolio, which uses the headless client and draws its own interface: its gauge and messages are work in the portfolio's repository, with the owner, after this task. Until then its pinned client must keep working, which the refusal's shape above guarantees.
- Tasks 65 and 66 name their decision record D31 in their drafts: they become D32 with this task (the supervisor renames them).
## Deliverables
- The change, its tests, D31, the documents, the changelog lines; execution notes that say what you chose where the task leaves a choice (the order of the checks, the fields' names, the refusal's shape, the widget's size after the change).
## Acceptance criteria
1. A visitor whose recorded spend of the day reached their ceiling is refused a chat turn, a job-offer analysis and a session, on both state stores and in degraded mode, until 00:00 UTC; a visitor with another IP hash is still served; the day of the service is not closed by it.
2. The share a client receives is a whole percentage of the visitor's own ceiling, never above 100, never an amount, and is present in the session response and in the `done` event of chat and job-offer turns.
3. The service's budget has three states for a client, the third from 75 percent of the daily budget; the field `budget` of health keeps its two values.
4. A client of the former shape works unchanged against the new service: it reads health, opens a session, completes a turn, and treats the refusal at the ceiling as a quota with its `Retry-After`. A test shows it.
5. The widget shows nothing of a share below 50, the gauge from 50, the message with the local hour and the contact link at 100, the line of the close-to-the-limit state, in English and in French; its build stays within the size budget, or the notes report by how much it does not.
6. The headless client exposes both values, typed; the guide's example and `examples/portfolio-demo/headless/` are the same page and draw them.
7. Every Convex function added or changed checks the service secret (rule 17), and the functions stay compatible with the image that runs before the push: `askfolio push` deploys the functions first.
8. The defaults are 1.00 and 4.00, each with its reason next to it; no document states the former default of the daily budget as the current one; `docs/10` section 5 is recomputed.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
## Notes for the implementer
- `docs/03-api-contract.md` is a contract: write the new fields there first, additive, and keep every existing example true.
- The owner's ruling of 2026-12-01 applies: correct what a real deployment can meet; a case no deployment meets goes into the notes, not into a mechanism.
- Several turns of one visitor in flight at once can each pass the ceiling: that is accepted (decision 6), the concurrency caps and the daily budget bound it. Do not add a reservation per visitor.
- Publish nothing, push nothing, deploy nothing; no paid run; do not read `.env` or `.env.backlog`.
## Execution notes
- 2026-12-04. The discussion with the owner: the decisions above. Two of the supervisor's proposals were changed by the owner (1.50 USD rather than 1.00 for their deployment, with a daily budget of 6.00 rather than 4.00; defaults of 1.00 and 4.00 rather than 0.50 and 2.00). One of the owner's ideas, a second gauge for the service's budget shown on hover from 75 percent, became the third state of decision 5, for the reasons written there.
