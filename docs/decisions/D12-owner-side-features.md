# D12 — Owner-side features: question log, no alerts, no contact capture

- **Status:** accepted
- **Date:** 2026-10-20

## Context

Much of the value of a portfolio assistant for its owner is the feedback loop: knowing what visitors ask, which questions go unanswered, and capturing leads. Some reference examples notify the owner of unknown questions and record visitor emails through tools. Each feature has a cost: alerts need a delivery channel and a definition of "unanswered"; contact capture adds personal data, consent handling and a side-effecting tool, against the least-privilege principle. The portfolio already has a contact page.

## Decision

- **Included: an anonymous question log**, kept in the state store (D15) with a configurable retention (30 days by default), IP addresses hashed with a daily salt. The owner reads it with `askfolio log export` on their own machine, as JSON or CSV; there is no API endpoint for it.
- **Excluded: alerts** when the agent cannot answer.
- **Excluded: contact capture** in the conversation. Contact belongs to the portfolio site; the widget links to its `contact-url`.

## Consequences

### Positive

- The owner sees what visitors ask and can improve the profile and the cards.
- The agent keeps no side-effecting tool. Of a visitor, the question log stores the text of their chat questions with the IP address hashed (never the address, never a job offer's text), for `ASKFOLIO_LOG_RETENTION_DAYS`, 30 days by default (`docs/06-security-and-abuse.md` section 9).

### Negative

- The owner must read the log actively; nothing is pushed.
- Leads depend on the visitor following the contact link.

`docs/05-agent-runtime.md` section 8 defines the question log; `docs/06-security-and-abuse.md` section 9 privacy and retention; `docs/07-maintainer-cli.md` section 2.8 `log export`.
