# Askfolio

[![Checks](https://github.com/DayriseA/askfolio/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/DayriseA/askfolio/actions/workflows/checks.yml)

Askfolio is a self-hostable AI agent for personal portfolio websites. A visitor of the portfolio, typically a recruiter, chats with the agent about the owner: their profile and career, each showcased project, and the fit between the owner and a job offer the visitor pastes or uploads as a PDF. The portfolio stays a plain static site: Askfolio is a separate service plus one embeddable web component, `<askfolio-chat>`, or, for a site that builds its own chat interface, a headless client; the site keeps working when the service is down. The agent explores a read-only snapshot of the owner's content with three tools, private projects can contribute without any source code reaching the visitor, and every cost has a hard ceiling.

## How it works

- **Build on the owner's machine.** The `askfolio` CLI reads `askfolio.yaml` and `profile/PROFILE.md`, clones each project at a pinned commit with the owner's own git credentials, filters and secret-scans the files, and renders a `CARD.md` per project, written by the owner's local coding agent following public prompts and checked by the CLI.
- **Ship a snapshot.** `askfolio push` packs the whole validated snapshot into an owner image, built on the generic service image, and deploys it: to Fly.io (`fly deploy --local-only`, after the state store's functions), or to a directory the local docker compose stack reads. The service loads the snapshot at startup; it never holds a git credential and never writes to the snapshot.
- **Explore, read-only.** For each question, the agent runs a tool loop with `list_files`, `search_files` and `read_file` over a scope view (`profile`, `project:<id>` or `all`). The loop's ceilings (steps, bytes read, time, spend) guard against a runaway turn; they are set well above what a demanding question needs. It has no shell, no code execution, no network tool and no write access.
- **Validate by tier.** Each project is `public`, `private` or `summary-only`. Answers that touched a `private` project are buffered and checked, by a deterministic pre-check and a judge (OpenAI Decisions API), for code that can be copied, raw or disguised, then rewritten or refused; a check that cannot conclude ends the turn with an error, never with an unchecked answer. `summary-only` projects exist on the host only as a card.
- **Bound the cost.** Cloudflare Turnstile at session creation, an origin allowlist, per-session and per-IP quotas, a spend ceiling per question and a daily budget in USD. The main model is any OpenAI-compatible endpoint, OpenRouter by default; the service runs on one small Fly.io machine that suspends when idle, or locally with docker compose.
- **Keep state outside the machine.** Sessions, conversations, counters and spend live in a state store, a Convex deployment in production. When it is unreachable the service keeps answering from memory, under a reduced daily budget.

## Integration

Add the script and the element to any page of the portfolio:

```html
<script type="module" src="…/askfolio-chat.js" async></script>

<askfolio-chat
  service-url="…"
  scope="all"
  lang="en"
  contact-url="/contact"></askfolio-chat>
```

Open the chat from a project page with a scope and a pre-filled draft. The draft is never sent without the visitor's action:

```js
document.querySelector("askfolio-chat").open({
  scope: "project:my-project",
  draft: "What was the hardest technical problem in this project?",
});
```

The widget script is one file, `askfolio-chat.js`. From `v0.2.0` on, it is attached to the GitHub release of each version, with the headless client's files; for a commit without a release, build this repository (`pnpm install && pnpm build`) and take `packages/widget/dist/askfolio-chat.js`. Copy it into the site and note the version and the commit next to it. There is no npm package (D14). Integrators serve `askfolio-chat.js` from their own static site, never from the Askfolio service, so the widget can still render its disabled state with the contact link when the service is unreachable (`docs/02-architecture.md` section 3.1).

The whole path, for a person or for a coding agent asked to integrate the widget, is in [`docs/13-integration-guide.md`](docs/13-integration-guide.md), which `askfolio guide integration` also prints: a running service, the file, the embedding, the site's side of security, the checks, and what only a human can decide.

A site that wants its own chat interface uses the headless client instead: `askfolio-client.js`, built next to the widget, handles health, Turnstile, the session, the streamed answers and job offers, and `askfolio-markdown.js` renders answers safely; the site draws everything, and owns the AI disclosure, safe rendering, its own degraded states and accessibility. Its guide is [`docs/14-headless-client.md`](docs/14-headless-client.md) (`askfolio guide headless`), with a reference example in `examples/portfolio-demo/headless/`.

## Documentation

| Document | Content |
|---|---|
| [AGENTS.md](AGENTS.md) | Start here to contribute: tooling, conventions, non-negotiable rules. |
| [docs/01-vision.md](docs/01-vision.md) | Problem, audiences, goals, non-goals, principles, gap versus existing projects. |
| [docs/02-architecture.md](docs/02-architecture.md) | The anchor document: components, vocabulary, contracts and principles. |
| [docs/03-api-contract.md](docs/03-api-contract.md) | Every endpoint, schema, SSE event, error code and limit behaviour. |
| [docs/04-snapshot-and-manifest.md](docs/04-snapshot-and-manifest.md) | `askfolio.yaml`, `manifest.json`, `meta.json`, `lock.json`, filters, secret scan, cards, tiers, the owner image. |
| [docs/05-agent-runtime.md](docs/05-agent-runtime.md) | Prompt assembly, caching, tools, tool loop, validation layer, judge rubric, the state store, cost accounting, snapshot loading. |
| [docs/06-security-and-abuse.md](docs/06-security-and-abuse.md) | Threat model, Turnstile, sessions, rate limits, daily budget, PDF handling, privacy, disclosures. |
| [docs/07-maintainer-cli.md](docs/07-maintainer-cli.md) | Every `askfolio` command and the owner's workflows, including rollback and evaluation. |
| [docs/08-widget.md](docs/08-widget.md) | `<askfolio-chat>` API, states, i18n, sanitisation, accessibility, integration recipe. |
| [docs/09-job-offer-analysis.md](docs/09-job-offer-analysis.md) | Job-offer inputs, PDF extraction, analysis flow, report schema, disclaimers. |
| [docs/10-configuration-reference.md](docs/10-configuration-reference.md) | Every `ASKFOLIO_*` variable with type, default and reader, and the bound on cost. |
| [docs/11-roadmap.md](docs/11-roadmap.md) | V1 checklist, backlog, rejected ideas. |
| [docs/12-operator-guide.md](docs/12-operator-guide.md) | Operating Askfolio for an owner: projects, cards, build, local push, evaluation, deployment. |
| [docs/13-integration-guide.md](docs/13-integration-guide.md) | Embedding the widget in a portfolio, step by step, for a person or their coding agent. |
| [docs/14-headless-client.md](docs/14-headless-client.md) | Building a portfolio's own chat interface on the headless client, step by step, with what the site owns. |
| [docs/decisions/](docs/decisions/README.md) | The decision records, with their index. |
| [CHANGELOG.md](CHANGELOG.md) | What each version changes for integrators and operators. |

## Repository layout

```
packages/shared    @askfolio/shared   types, Zod schemas, constants
packages/service   @askfolio/service  HTTP service, agent runtime, validation layer
packages/cli       @askfolio/cli      the askfolio command
packages/widget    @askfolio/widget   <askfolio-chat>, and the headless client
packages/state     @askfolio/state    state store implementations, Convex backend
examples/          demo portfolio pages (the widget, and the headless client's reference example)
deploy/            Dockerfile, docker compose, Fly.io reference configuration
docs/              specifications and decisions
scripts/           the development container's launcher, checks, build helpers
working_docs/      work material: the backlog, plans, notes
```

## Status

Production has run since the first deployment on 2026-11-02. Its first version line, 0.1.0, was closed on 2026-12-02 by the tag `v0.1.0`; 0.2.0, the first version with a GitHub release, was released on 2026-12-05; `CHANGELOG.md` lists the versions. Every task of the V1 backlog is done. The documents in `docs/` are the contract for the V1 implementation; the checklist in `docs/11-roadmap.md` defines when V1 is done.

## License

MIT. See [LICENSE](LICENSE).
