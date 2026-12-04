# D22 — A headless client next to the widget

- **Status:** accepted, amended by D30 (distribution by GitHub release, no npm package)
- **Date:** 2026-11-16
- **Amends:** D13 (how a portfolio consumes Askfolio)

## Context

D13 has the portfolio embed the widget. The widget suits an integrator who wants to write no code: CSS variables, a few attributes, `open()`, `close()` and events. It does not suit one who wants their own interface: the panel sits in a fixed corner, its markup is closed in a Shadow DOM, and its session lives in memory, so each full page load of a site with several pages costs a new session, a new Turnstile check and the conversation. The HTTP API already serves clients other than the widget (`askfolio eval`, the development SSE client), and validation and buffering happen in the service, so another client weakens neither. What every integrator would rewrite is the transport the widget already has and tests: health, Turnstile, sessions, the SSE stream and its failures, the upload, safe Markdown.

Rejected alternatives:

- **A guide and a reference example, with no shared code.** No risk to the widget, but every integrator, the owner first, rewrites the stream and failure logic.
- **The client plus a full state machine, the widget's controller reduced to a view.** The best deduplication, but the largest risk to the widget's behaviour and size, before any integration shows the duplication it would remove. It waits until the owner's own integration shows it.
- **A sixth package for the client.** It would touch the generic image, the development container's volumes, the dependency check and `AGENTS.md`, for code that ships as a built file, like the widget.

## Decision

- **Two integration options.** The widget, unchanged, for an integrator who wants to write no code. A headless client, with no visuals, for an integrator who builds their own interface. Both use the contract of `docs/03-api-contract.md`; neither adds an endpoint.
- **The shape of the client.** The transport moves out of the widget into client modules free of zod: health, session, Turnstile rendered into a container the caller gives, the SSE stream, the upload with failure codes instead of labels. A small client class keeps the session token, the limits and the conversation id, resends once on `401` and on `404 not_found`, returns typed failures and can abort. Markdown rendering with the widget's allowlist is a separate entry. The widget imports the same modules; the interface's state stays with the site. The client is a second build output inside `packages/widget`, with no custom element, distributed like the widget as a built file the integrator copies and serves; there is no sixth package. Its guide is `docs/14-headless-client.md`.
- **Rules 1 and 13 outside the widget.** Askfolio states the rules and guarantees what its own code can; what the integrator's interface does is the integrator's responsibility, and nothing in the service or the client checks it.
  - Rule 1. The client guarantees that loading it makes no request and cannot break the page, that failures come back as results, never as unhandled exceptions, and that it reports the service's state (available, unavailable, budget exhausted). The integrator serves the client file from their own site, never from the service, hides or disables their chat interface when the service is unavailable, and makes no content of the page depend on the chat.
  - Rule 13. The widget still shows the disclosure permanently. The client exports the official text, the widget's `panel.disclosure` in English and French, and refuses a job-offer report that has no `disclaimer`. Showing the disclosure permanently is the integrator's duty, as displaying the notices already is (`docs/06-security-and-abuse.md` section 10).
- **A session may outlive a page, with the headless client only.** The client keeps what it needs to continue, the token, its expiry, the limits, the conversation id and its scope, in `sessionStorage`, so a full page load of the same site in the same tab keeps the session and the conversation. Memory alone is the fallback: when the storage is unavailable or refuses a write, and when the integrator turns it off. Never `localStorage`, never a cookie: with a storage shared between tabs, two tabs would share one session, and a session has one open stream. The widget does not change and keeps its token in memory. No endpoint returns a conversation's history: the site keeps the messages it shows if it wants to show them again.

## Consequences

### Positive

- An integrator, the owner first, builds their own interface on tested transport instead of rewriting it.
- A site with several pages keeps the session and the conversation across page loads, with no new Turnstile check.
- The widget and the client share one implementation of the contract.

### Negative

- The integrator of the headless client owns what the widget did for them: the disclosure on screen; safe rendering of answers, since without the Shadow DOM boundary a misuse of `innerHTML` is the site's risk (T11); degradation when the service is down; accessibility.
- The guarantee that events carry no message text (`docs/08-widget.md` section 4) is a property of the widget only: with the headless client, the page holds the text.
- `sessionStorage` is storage on the visitor's device. `docs/06-security-and-abuse.md` section 10 states the facts; the integrator, as controller, concludes on consent for their own site.
- Two build outputs and their sizes to watch; moving the transport puts the widget's behaviour at risk, which its existing tests guard.

### Follow-ups

- `docs/02-architecture.md`: section 1 (property 1), the glossary (Integrator, Headless client), section 3.1 and section 13. Section 3.1 states the widget's distribution as `docs/08-widget.md` section 1 does (S98 (b)): a pinned build the integrator copies; the npm package and the GitHub release asset are planned, not published.
- `docs/03-api-contract.md` sections 4.2 (client storage) and 11 (the resend after `401` drops the conversation id); `docs/06-security-and-abuse.md` section 10; `AGENTS.md` rules 1 and 13; `docs/11-roadmap.md` section 3.
- `docs/14-headless-client.md`, a fork at the top of `docs/13-integration-guide.md`, `askfolio guide headless` (`docs/07-maintainer-cli.md` section 2.11) and a reference example.
- The full state machine is a new decision, once the owner's integration shows the duplication.
