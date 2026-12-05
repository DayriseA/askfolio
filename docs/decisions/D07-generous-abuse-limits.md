# D7 — Abuse limits are necessary but generous

- **Status:** accepted, amended by D29 (the ceilings of one question are safety nets against a runaway loop, not rations of a legitimate question) and by D31 (a spend ceiling per visitor and per day)
- **Date:** 2026-10-19

## Context

Research reports 01 and 02 identified cost as the first threat to an anonymous LLM endpoint: the likely attack is a bill ("denial of wallet"), not a breach. Most existing portfolio chats have no rate limiting, and the few that do keep counters in memory. Limits that are too tight would hurt the very visitors the product is for: a recruiter who is curious and asks many follow-up questions must never be cut off. Field reports also show that client-side limits are bypassed and only server-side, persistent limits count.

## Decision

Abuse ceilings exist and are enforced server-side, but their defaults are generous for humans and hostile to scripts. Hard ceilings exist at three levels: the provider key spend limit (set by the owner at the provider), the service daily budget with a cut-off, and per-session and per-IP quotas. Turnstile protects session creation. Every limit is a configuration variable with a default defined in `@askfolio/shared`. When a limit is reached, the API returns a specific error code and the widget shows a polite message with the contact link.

## Consequences

### Positive

- Worst-case spend per day is bounded by configuration.
- A legitimate visitor is very unlikely to hit a limit.
- Counters live in the state store (D19), so they survive restarts and deploys.

### Negative

- Generous defaults let a determined human-assisted abuser spend up to the daily budget; the budget is the real ceiling.
- When the budget is exhausted, every visitor loses the feature until 00:00 UTC.

### Follow-ups

- `docs/06-security-and-abuse.md` sets the default values and the threat model; `docs/10-configuration-reference.md` lists the variables.
- The owner must set a spend limit on the provider key; deployment docs must say so.
