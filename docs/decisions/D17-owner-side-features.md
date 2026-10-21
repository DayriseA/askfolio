# D17 — Owner-side features in V1

- **Status:** accepted (question log storage and `log export` amended by D22)
- **Date:** 2026-10-20

## Context

Research report 01 found that the perceived value of a portfolio agent comes largely from the owner's feedback loop: knowing what visitors ask, which questions go unanswered, and capturing leads. Ed Donner's reference example notifies the owner of unknown questions and records visitor emails through tools. Each feature has a cost: alerts need a delivery channel and a definition of "unanswered"; contact capture adds personal data, consent handling and a side-effecting tool, against the least-privilege principle. The portfolio already has a contact page.

## Decision

V1 includes:

- an anonymous question log, stored in SQLite with configurable retention (default 30 days), IPs hashed with a daily salt.

V1 excludes:

- alerts when the agent cannot answer;
- contact capture in the conversation. Contact belongs to the portfolio site; the widget links to `contact-url`.

## Consequences

### Positive

- The owner sees what visitors ask and can improve the profile and cards.
- The agent keeps no side-effecting tool, and the service stores no visitor personal data beyond hashed IPs.

### Negative

- The owner must read the log actively; nothing is pushed.
- Leads depend on the visitor following the contact link.

### Follow-ups

- `docs/05-agent-runtime.md` defines the question log schema; `docs/06-security-and-abuse.md` covers privacy and retention.
- The owner reads the log with `askfolio log export`, run on the host through `fly ssh console` or inside the local container, which outputs JSON or CSV (`docs/07-maintainer-cli.md`); there is no API endpoint for it.
- Owner alerts remain an open backlog question.
