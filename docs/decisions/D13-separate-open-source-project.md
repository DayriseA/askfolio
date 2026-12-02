# D13 — Separate open-source project; the portfolio consumes the widget

- **Status:** accepted, amended by D22 (a headless client next to the widget) and by D30 (distribution by GitHub release, no npm package)
- **Date:** 2026-10-20

## Context

The prior-art survey (research report 01) found that every popular portfolio chat is a complete site whose agent cannot be separated from it, and that no open-source, self-hostable equivalent of the documentation "Ask AI" widgets exists for portfolios. The owner's portfolio must stay a plain static site that works without the agent. Keeping the agent in the portfolio repository would mix content, site and service, and would make the agent unusable by anyone else.

## Decision

The agent is a separate, open-source project, Askfolio. The portfolio remains a static site that embeds the widget. Askfolio is a small pnpm monorepo with five packages: `@askfolio/widget`, `@askfolio/service`, `@askfolio/cli`, `@askfolio/state` and `@askfolio/shared`. It is distributed as a generic Docker image (the service, without owner content; the owner's snapshot ships in an owner image built from it on the owner's machine, D3) and as a widget script, published as the npm package `@askfolio/widget` and as a GitHub release asset, which the integrator serves from their own static site.

## Consequences

### Positive

- The portfolio has no runtime dependency on the agent (principle 1).
- Other developers can deploy Askfolio for their own portfolio.
- Public card prompts and public code support the transparency principle.

### Negative

- Two repositories to maintain for the owner: the portfolio and Askfolio.
- Owner-specific content must never enter the Askfolio repository; it lives in the owner's workspace (`askfolio.yaml`, `PROFILE.md`).
- Release, versioning and licensing of a public project become the owner's responsibility; the license is MIT, added at repository creation on 2026-10-20.

### Follow-ups

- `docs/08-widget.md` defines how the widget script is distributed and embedded.
- The license is MIT; publication to npm and GitHub releases remains the owner's responsibility.
