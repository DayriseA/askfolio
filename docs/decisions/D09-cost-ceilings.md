# D9 — Cost ceilings

- **Status:** accepted
- **Date:** 2026-10-19

## Context

Cost is the first threat to an anonymous LLM endpoint: the likely attack is a bill ("denial of wallet"), not a breach. Client-side limits are bypassed; only server-side, persistent limits count. Limits that are too tight would hurt the very visitors the product is for: a curious recruiter who asks many follow-up questions must never be cut off, and a question that needs a real investigation in a repository must get a complete answer.

A demanding legitimate question (checking four claims of a project's presentation in its code, on a project of 773 files) measured 17 steps, 31 tool calls and files of a few hundred lines read whole, for 0.03 to 0.12 USD. Short reads cost more than long ones: a file read in several windows takes several steps, and each step sends the whole context again.

Quotas count messages, not money, and sit far above a person's use, so without a ceiling in money one determined visitor could spend the whole daily budget and close the service for everyone until 00:00 UTC.

Rejected alternatives:

- **The provider key's limit as the only guard**: when reached, the service stops for every visitor until the next day; a single runaway turn must not cost the day.
- **No forced answer at a per-question ceiling**: a turn that does meet one (a model reading in circles) would end with nothing.
- **A ceiling per session**: the widget keeps its session in memory, so every page load would reset the count.
- **A reservation per visitor**: it would refuse a visitor's turn on what other tabs of theirs might spend; the concurrency caps and the daily budget already bound turns in flight.
- **The service's budget shown in the visitor's gauge**: it would move without the visitor doing anything and tell every visitor how much the site is used.

## Decision

- **Server-side ceilings, generous for humans and hostile to scripts**, every one a configuration variable with a default in `@askfolio/shared` (`AGENTS.md` rules 11 and 12). Turnstile protects session creation. A limit reached returns a specific error code, and the widget shows a polite message with the contact link.
- **Hard ceilings at four levels:**
  - the provider's limit outside the code: a key's daily limit at the provider, or included credits with auto-reload off (D3);
  - the service's daily budget, `ASKFOLIO_DAILY_BUDGET_USD` (4.00 USD), which stops new turns once reached; 0 is the kill switch;
  - a spend ceiling per visitor and per UTC day, `ASKFOLIO_VISITOR_DAILY_BUDGET_USD` (1.00 USD), the visitor being the IP hash of the day;
  - per-session and per-IP quotas.
- **The ceilings of one question are safety nets against a runaway loop, not rations.** Each sits well above what the most demanding legitimate question measured: 60 steps, 20 tool calls per step, 1 MiB of tool results, reads of 2,000 lines, 8,192 output tokens per step, 300 seconds per turn, and a spend net of 0.50 USD per question (`ASKFOLIO_MAX_TURN_COST_USD`). The step ceiling, the bytes of tool results and the spend net make the turn answer at once with what it found; the calls per step refuse the extra calls of that step, the output cap can cut an answer short (marked ` …`), and the turn's timeout ends it with an error. No word about a budget reaches the visitor, and the system prompt does not tell the model its budget is limited. The reasoning effort is a stated setting, unset by default.
- **The visitor's ceiling.** The service records each visitor's spend of the day with the turn's cost, a job-offer analysis included. Once it reaches the ceiling, a session creation, a message or a job offer from that visitor is refused with `429 rate_limited`, `Retry-After` until 00:00 UTC and `limit: "visitor_daily_budget"`; the others are served. No reservation: the last turn may pass the ceiling by its own cost.
- **What a client receives**: the visitor's share of their ceiling as a whole percentage (`visitorShare`), never an amount, and the service's budget as `ok`, `near_limit` (from 75 percent) or `exhausted` (`budget`). The widget shows nothing below 50 percent, a discreet gauge from 50, and at 100 a message with the hour it starts again in the visitor's local time. The model is told nothing of either.
- **Guidance for an operator**: the visitor's ceiling at a quarter of the daily budget or less, and the provider key's limit above the daily budget, since the turns in flight when the budget cuts off can overshoot it.

## Consequences

### Positive

- Worst-case spend per day is bounded by configuration, and the worst single turn has a bound that can be written.
- A question that needs a real investigation gets a complete answer, and each per-question ceiling has a stated purpose and a measured basis.
- One visitor cannot spend the whole day: they stop at about their ceiling, and the day's budget is shared among several visitors. A visitor sees their use coming and knows when it starts again.
- Counters live in the state store (D15), so they survive restarts and deploys.

### Negative

- A turn can cost more than the 0.05 USD it reserves against the daily budget, so the turns in flight when the budget cuts off can overshoot it; the provider key's limit is the ceiling above.
- When the daily budget is exhausted, every visitor loses the feature until 00:00 UTC.
- People behind one address share one ceiling; a visitor who changes network starts at zero; several turns of one visitor in flight can each pass the ceiling.
- A long investigation takes 30 to 70 seconds, during which the visitor sees progress events.

`docs/05-agent-runtime.md` sections 4 and 9, `docs/06-security-and-abuse.md` section 4 and `docs/10-configuration-reference.md` section 5 hold the values and their reasons.
