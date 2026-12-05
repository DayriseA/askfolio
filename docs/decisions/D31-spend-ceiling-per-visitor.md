# D31 — A spend ceiling per visitor and per day, shown as a share used

- **Status:** accepted
- **Date:** 2026-12-04; the single `budget` field and the rule on unknown values settled on 2026-12-05, before the record was merged
- **Amends:** D7 (a fourth hard ceiling, per visitor and in money), D29 (its consequence "until the spend ceiling per visitor exists")

## Context

Since D29 one question may take a real investigation, and the cost guard sits above the question: the daily budget, the provider key's limit and the quotas. The quotas count messages, not money, and are far above a person's use, so one determined visitor can still spend the whole daily budget and close the service for everyone until 00:00 UTC (D29, "Negative"). The owner's intent of 2026-12-01, settled with them on 2026-12-04: a budget per visitor and per day, in USD, whatever the depth of each question.

Rejected alternatives:

- **A ceiling per session.** The widget keeps its session in memory, so every page load opens a new one: the count would start again at each reload.
- **A reservation per visitor**, as the daily budget reserves 0.05 USD per turn in flight. It would refuse a visitor's turn on what other tabs of theirs might spend; the concurrency caps and the daily budget already bound turns in flight.
- **The service's budget in the visitor's gauge**, or a second gauge for it shown on hover. It would move without the visitor doing anything, tell every visitor how much the site is used, and need a pointer many phone visitors do not have.

## Decision

- **Who a visitor is.** The IP hash of the UTC day (`docs/06-security-and-abuse.md` section 9). Two people behind one address share a ceiling; a visitor who changes network gets a new one; the daily budget stays the net above.
- **The ceiling.** `ASKFOLIO_VISITOR_DAILY_BUDGET_USD`, 1.00 USD per visitor and per UTC day by default. The service records each visitor's spend of the day with the turn's cost, a job-offer analysis included (the dearest request). The visitor's counter holds the cost that a turn's finish records: not a judge call of the observation mode of public answers (`ASKFOLIO_JUDGE_OBSERVE_PUBLIC`, off by default, made after delivery and not part of the visitor's request), nor the rows saved alone when a finish fails (`turn_spend_recorded_alone`, an error path); both still count in the daily budget. A chat turn, a job offer and a session creation are refused once the visitor's recorded spend has reached the ceiling, until 00:00 UTC. No reservation: the last turn may pass the ceiling by the cost of one turn.
- **The daily budget moves from 2.00 to 4.00 USD** (the owner's decision under `AGENTS.md` rule 12): one visitor is now bounded by their own ceiling, so the day's budget serves several visitors instead of protecting against one. The provider key's limit and the quotas keep their roles.
- **Guidance for an operator.** Keep the ceiling per visitor at a quarter of the daily budget or less; raise the budget before the ceiling; keep the provider key's limit above the daily budget, since the turns in flight when the budget cuts off can overshoot it (D29). The owner's deployment: 1.50 USD per visitor, 6.00 per day, a key limit of 7 USD.
- **What a client receives.** The visitor's share: what they spent today over their ceiling, a whole percentage from 0 to 100, never an amount. It is not what remains for them: the ceiling is a limit, not a reserve, and the daily budget can close the day whatever a visitor's share. And the service's budget in three states: `ok`, `near_limit` (from 75 percent of the daily budget), `exhausted`. The share is a new field, `visitorShare`. The budget's state is the existing field `budget` of health, which gains the third value `near_limit`, and the same field carries it in the session response, at the end of every turn and in a refusal by admission: one notion, one name, rather than a second field saying almost the same thing beside it. A client ignores a field it does not know and reads a `budget` value it does not know as `ok` (`docs/03-api-contract.md` section 1).
- **The refusal at the ceiling** is `429 rate_limited`, with `Retry-After` until 00:00 UTC and a new field naming the limit, `limit: "visitor_daily_budget"`: the visitor's ceiling is a quota, theirs alone, not the service's budget, which `503 budget_exhausted` keeps for a closed day.
- **The interface.** Nothing below 50 percent; from 50 percent a discreet gauge; at 100 percent a message that the visitor reached their limit for today and when it starts again, in their local time, with the contact link. Close to the limit, one discreet line that the assistant may pause until that hour; the exhausted state's message gains the hour.
- **D29's rule on answers is unchanged.** The model is told nothing of a share, and its answers say nothing of a budget; the interface shows the share.

## Consequences

### Positive

- One visitor can no longer spend the whole day at their own pace: they stop at about their ceiling, plus the turns that were in flight when the ceiling was reached (at the measured cost of a demanding question, 0.12 USD: below 1.96 USD of the 4.00 with eight of them in flight; the bound by the mechanisms is in `docs/10-configuration-reference.md` section 5); the day's budget is shared among several visitors.
- A visitor sees their own use coming before it stops them, and knows when it starts again.

### Negative

- People behind one address (an office, a carrier's NAT) share one ceiling.
- Several turns of one visitor in flight at once can each pass the ceiling; the concurrency caps and the daily budget bound them.
- The share follows the IP hash, not the session: a visitor who changes network starts at zero.
- Compatibility with the 0.1.0 widget and headless client is not kept: they read a health answer whose `budget` is `near_limit` as unusable, and show the service as unavailable while the budget is close to its limit. The widget and client files are updated together with the service.

### Follow-ups

- `docs/03-api-contract.md` (the new fields, the refusal), `docs/05-agent-runtime.md` sections 8 and 9 (the counter, admission), `docs/06-security-and-abuse.md` (T2, what is stored), `docs/08-widget.md` and `docs/14-headless-client.md` (what is drawn), `docs/10-configuration-reference.md` (the variable, the bound on cost).
