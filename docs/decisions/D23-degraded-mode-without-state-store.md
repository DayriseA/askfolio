# D23 — Degraded mode when the state store is unreachable

- **Status:** accepted
- **Date:** 2026-10-21

## Context

With the state in Convex (D22), a Convex outage or a network problem between Fly and Dublin would otherwise take the agent down, although most of what the state holds is not needed to answer a visitor: session tokens are already stateless HMAC tokens (`docs/03-api-contract.md` section 4), and conversations, counters and the question log are working data. The real risk of answering without the state is cost: the day's spend recorded remotely is unknown, so the service could exceed its daily budget. That risk is bounded twice already, by the provider key limits, which remain the hard ceilings (principle 6), and by the service's own soft ceilings, which must not be weakened (rule 12).

## Decision

- When a state call cannot reach Convex (transport failure, timeout past `ASKFOLIO_STATE_TIMEOUT_MS`, a refusal by the deployment, or a refused secret), the service switches to a `MemoryStateStore` held in the process, retries the failed operation there, and keeps answering. An error that visitor input could provoke (a function's validation or handler error) never switches. It retries Convex in the background and switches back as soon as a probe succeeds: the spend, counters and revocations recorded in memory are replayed to Convex, then the memory store is cleared.
- A switch never makes counters more permissive: memory counters start from the last values the process saw from Convex, and recovery raises the Convex counters to at least the memory values.
- Sessions keep working: a valid, unexpired token is accepted and its session record is recreated on first use. Conversations, counters and salts live in memory meanwhile; question-log rows written during the outage may be lost.
- A conservative **degraded budget** applies, because the remote daily spend is unknown: a configurable fraction of `ASKFOLIO_DAILY_BUDGET_USD` (`ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION`), never more than what remained of the day's budget when the state was last seen. The provider key limits remain the hard backstop.
- The degraded state is reported in `GET /v1/health` (a new `state` field, a contract change) and in logs. The visitor sees nothing, unless the outage breaks something visible to them, such as resuming a conversation after a page reload.

## Consequences

### Positive

- A Convex outage costs neither the portfolio nor the agent; the widget keeps working.
- Cost stays bounded by the degraded budget and the provider key limits.

### Negative

- A process that starts while Convex is unreachable counts per-session and per-IP quotas from zero; the degraded budget bounds abuse meanwhile.
- Conversations started on one side of the switch are unknown on the other side; the widget already handles this with a new conversation and a notice.
- The service has two store paths to test; the shared conformance suite and degraded-mode tests cover them.

### Follow-ups

- `docs/05-agent-runtime.md` section 8 defines the switch, the recovery and the degraded budget; `docs/03-api-contract.md` section 9 the health field; `docs/06-security-and-abuse.md` the ceilings; `docs/10-configuration-reference.md` the variables.
