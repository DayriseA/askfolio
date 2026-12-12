# D13 — A separate open-source project; the widget and the headless client

- **Status:** accepted
- **Date:** 2026-10-20

## Context

Popular portfolio chats are complete sites whose agent cannot be separated from them, and no open-source, self-hostable equivalent of the documentation "Ask AI" widgets exists for portfolios. A portfolio must stay a plain static site that works without the agent. Keeping the agent in the portfolio's repository would mix content, site and service, and make the agent unusable by anyone else.

A widget suits an integrator who wants to write no code: CSS variables, a few attributes, a couple of methods and events. It does not suit one who wants their own interface: its panel sits in a fixed corner, its markup is closed in a Shadow DOM, and its session lives in memory, so each full page load of a site with several pages costs a new session, a new Turnstile check and the conversation. What such an integrator would otherwise rewrite is the transport the widget already has and tests: health, Turnstile, sessions, the SSE stream and its failures, the upload, safe Markdown.

Rejected alternatives:

- **A guide and a reference example with no shared code**: every integrator rewrites the stream and failure logic.
- **A full state machine shared by the widget and the client**: the largest risk to the widget's behaviour and size, before any integration shows the duplication it would remove.
- **A sixth package for the client**: it would touch the generic image, the development container and the dependency rules, for code that ships as a built file like the widget.

## Decision

- **A separate project.** Askfolio is its own open-source repository (MIT), a pnpm monorepo with five packages: `@askfolio/widget`, `@askfolio/service`, `@askfolio/cli`, `@askfolio/state` and `@askfolio/shared`. It ships a generic service image (D4) and the built files of the widget and the headless client (D14). Owner content never enters the repository; it lives in the owner's workspace.
- **Two integration options, one contract.** Both use the API of `docs/03-api-contract.md`; neither adds an endpoint.
  - The widget, `<askfolio-chat>`, for an integrator who wants to write no code.
  - A headless client with no visuals, for an integrator who builds their own interface: a second build output of `packages/widget`, free of zod and with no custom element, holding the transport the widget itself uses, a small class that keeps the session token, the limits and the conversation id, and a separate Markdown entry with the widget's allowlist.
- **The integrator serves the file from their own site**, never from the service, so the portfolio does not depend on the service.
- **Rules 1 and 13 outside the widget.** Askfolio guarantees what its own code can; what the integrator's interface does is the integrator's duty, and nothing in the service or the client checks it.
  - Rule 1: loading the client makes no request and cannot break the page, failures come back as results rather than exceptions, and the client reports the service's state. The integrator hides or disables their interface when the service is unavailable.
  - Rule 13: the widget shows the disclosure permanently. The client exports the official text in English and French and refuses a job-offer report without its `disclaimer`; showing the disclosure is the integrator's duty.
- **Session storage.** The headless client keeps its session (token, expiry, limits, conversation id and scope) in `sessionStorage`, so a page load in the same tab continues it, with memory as the fallback. Never `localStorage` or a cookie: two tabs would share one session, and a session has one open stream. The widget keeps its token in memory. No endpoint returns a conversation's history.

## Consequences

### Positive

- The portfolio has no runtime dependency on the agent (principle 1), and other developers can deploy Askfolio for their own portfolio.
- An integrator builds their own interface on tested transport, and a site with several pages keeps the session and the conversation across page loads.
- The widget and the client share one implementation of the contract.

### Negative

- The owner maintains two repositories, the portfolio and Askfolio; releases and licensing of a public project are their responsibility.
- The integrator of the headless client owns what the widget did for them: the disclosure on screen, safe rendering of answers (without the Shadow DOM boundary, a misuse of `innerHTML` is the site's risk), degradation when the service is down, accessibility. The guarantee that widget events carry no message text does not extend to a page that holds the text.
- `sessionStorage` is storage on the visitor's device: the integrator, as controller, concludes on consent for their own site.
- Two build outputs and their sizes to watch.

`docs/08-widget.md`, `docs/13-integration-guide.md` and `docs/14-headless-client.md` hold the contract for integrators.
