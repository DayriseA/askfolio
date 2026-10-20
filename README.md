# Askfolio

Askfolio is a self-hostable AI agent for personal portfolio websites. A visitor of the portfolio, typically a recruiter, chats with the agent about the owner: their profile and career, each showcased project, and the fit between the owner and a job offer the visitor pastes or uploads as a PDF. The portfolio stays a plain static site: Askfolio is a separate service plus one embeddable web component, `<askfolio-chat>`, and the site keeps working when the service is down. The agent explores a read-only snapshot of the owner's content with three tools, private projects can contribute without any source code reaching the visitor, and every cost has a hard ceiling.

## How it works

- **Build on the owner's machine.** The `askfolio` CLI reads `askfolio.yaml` and `PROFILE.md`, clones each project at a pinned commit with the owner's own git credentials, filters and secret-scans the files, and generates a `CARD.md` per project from public prompts.
- **Ship a snapshot.** `askfolio push` uploads only the changed projects to the host, where `askfolio snapshot apply` builds a new version and swaps it in atomically. The host never holds a git credential.
- **Explore, read-only.** For each question, the agent runs a bounded tool loop with `list_files`, `search_files` and `read_file` over a scope view (`profile`, `project:<id>` or `all`). It has no shell, no code execution, no network tool and no write access.
- **Validate by tier.** Each project is `public`, `private` or `summary-only`. Answers that touched a `private` project are buffered and checked by a judge (OpenAI Decisions API) for raw or disguised code, then rewritten or refused. `summary-only` projects exist on the host only as a card.
- **Bound the cost.** Cloudflare Turnstile at session creation, an origin allowlist, per-session and per-IP quotas, and a daily budget in USD. The main model is any OpenAI-compatible endpoint, OpenRouter by default; the service runs on one small Fly.io machine that suspends when idle, or locally with docker compose.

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

The widget script is published as the npm package `@askfolio/widget` (`dist/askfolio-chat.js`) and as a GitHub release asset. Integrators serve `askfolio-chat.js` from their own static site, never from the Askfolio service, so the widget can still render its disabled state with the contact link when the service is unreachable (`docs/02-architecture.md` section 3.1). Distribution details are in `docs/08-widget.md`.

## Documentation

| Document | Content |
|---|---|
| [AGENTS.md](AGENTS.md) | Start here to contribute: tooling, conventions, non-negotiable rules. |
| [docs/01-vision.md](docs/01-vision.md) | Problem, audiences, goals, non-goals, principles, gap versus existing projects. |
| [docs/02-architecture.md](docs/02-architecture.md) | The anchor document: components, vocabulary, contracts and principles. |
| [docs/03-api-contract.md](docs/03-api-contract.md) | Every endpoint, schema, SSE event, error code and limit behaviour. |
| [docs/04-snapshot-and-manifest.md](docs/04-snapshot-and-manifest.md) | `askfolio.yaml`, `manifest.json`, `meta.json`, `lock.json`, filters, secret scan, cards, tiers, snapshot store. |
| [docs/05-agent-runtime.md](docs/05-agent-runtime.md) | Prompt assembly, caching, tools, tool loop, validation layer, judge rubric, SQLite schema, cost accounting. |
| [docs/06-security-and-abuse.md](docs/06-security-and-abuse.md) | Threat model, Turnstile, sessions, rate limits, daily budget, PDF handling, privacy, disclosures. |
| [docs/07-maintainer-cli.md](docs/07-maintainer-cli.md) | Every `askfolio` command and the owner's workflows, including rollback and evaluation. |
| [docs/08-widget.md](docs/08-widget.md) | `<askfolio-chat>` API, states, i18n, sanitisation, accessibility, integration recipe. |
| [docs/09-job-offer-analysis.md](docs/09-job-offer-analysis.md) | Job-offer inputs, PDF extraction, analysis flow, report schema, disclaimers. |
| [docs/10-configuration-reference.md](docs/10-configuration-reference.md) | Every `ASKFOLIO_*` variable with type, default and reader. |
| [docs/11-roadmap.md](docs/11-roadmap.md) | V1 checklist, backlog, rejected ideas. |
| [docs/decisions/](docs/decisions/README.md) | Decision records D1 to D18. |

## Repository layout

```
packages/shared    @askfolio/shared   types, Zod schemas, constants
packages/service   @askfolio/service  HTTP service, agent runtime, validation layer
packages/cli       @askfolio/cli      the askfolio command
packages/widget    @askfolio/widget   <askfolio-chat>
examples/          demo portfolio page
deploy/            Dockerfile, docker compose, Fly.io reference configuration
docs/              specifications and decisions
```

## Status

Specification stage, no code yet. The documents in `docs/` are the contract for the V1 implementation; the checklist in `docs/11-roadmap.md` defines when V1 is done.

## License

MIT. See [LICENSE](LICENSE).
