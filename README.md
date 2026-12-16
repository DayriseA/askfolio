# Askfolio

[![Checks](https://github.com/DayriseA/askfolio/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/DayriseA/askfolio/actions/workflows/checks.yml)

Askfolio is a self-hostable AI agent for personal portfolio websites. A visitor, typically a recruiter, chats with it about the owner: their profile and career, each showcased project, and how well the owner fits a job offer the visitor pastes or uploads as a PDF. The portfolio stays a plain static site: Askfolio is a separate service plus one embeddable web component, `<askfolio-chat>`, or a headless client for a site that draws its own chat interface, and the site keeps working when the service is down.

## How it works

- **Build on the owner's machine.** The `askfolio` CLI reads `askfolio.yaml` and `profile/PROFILE.md`, clones each project at a pinned commit with the owner's own git credentials, filters and secret-scans the files, and adds a `CARD.md` per project, written by the owner's local coding agent from public prompts and checked by the CLI.
- **Ship a snapshot.** `askfolio push` packs the validated snapshot into an owner image built on the generic service image and deploys it to Fly.io, or writes it to a directory the local docker compose stack reads. The running service never holds a git credential and never writes to the snapshot.
- **Explore, read-only.** For each question, the agent runs a bounded tool loop with three tools, `list_files`, `search_files` and `read_file`, over the scope of the question: the profile, one project, or everything. It has no shell, no code execution, no network tool and no write access.
- **Validate by tier.** Each project is `public`, `private` or `summary-only`. An answer that touched a `private` project is held back and checked, by a deterministic pre-check and a judge model (OpenAI Decisions API), for code that could be copied, raw or disguised: an answer that passes is sent as it is, one that does not is rewritten or refused. A check that cannot conclude ends the turn with an error, never with an unchecked answer. A `summary-only` project exists on the host only as its card.
- **Bound the cost.** The main model is an OpenAI-compatible endpoint (OpenRouter by default) or Anthropic's Messages API, one or two in a configured order. Costs are bounded at four levels: the provider's own limit, a daily budget in USD, a spend ceiling per visitor and per day, and per-session and per-IP quotas, with a spend net per question on top. Cloudflare Turnstile guards session creation, and an origin allowlist the API.
- **Keep state outside the machine.** Sessions, conversations, counters and spend live in a Convex deployment in production; the service runs on one small Fly.io machine that suspends when idle. When Convex is unreachable, the service keeps answering from memory under a reduced daily budget.

## Try it locally

This runs the service and a demo portfolio page on your machine, on a small fixture snapshot, so you need neither your own repositories nor cards. You need git, Docker with compose, Node 26, and pnpm at the version `packageManager` in `package.json` pins, which step 1 installs.

1. Clone the repository, install the pinned pnpm (skip that line if you already have it, or run `corepack enable` instead where corepack is installed) and build:

   ```bash
   git clone https://github.com/DayriseA/askfolio.git
   cd askfolio
   npm install -g "$(node -p "require('./package.json').packageManager")"
   pnpm install --frozen-lockfile
   pnpm build
   ```

2. Write the fixture snapshot, two demo projects (one `public`, one `summary-only`), to `snapshot/`, where the local stack reads it:

   ```bash
   node scripts/dev/make-fixture-snapshot.mjs snapshot
   ```

3. Create the environment file from the example. It uses Cloudflare's Turnstile test keys and keeps the state in memory:

   ```bash
   cp deploy/.env.example .env
   ```

4. Copy the widget build into the demo page:

   ```bash
   pnpm --filter ./examples/portfolio-demo prepare-assets
   ```

5. Start the stack (it builds the generic service image the first time):

   ```bash
   docker compose -f deploy/docker-compose.yml up -d --build
   ```

6. Check the service, then open the demo page at <http://localhost:5173>:

   ```bash
   curl http://localhost:8787/v1/health
   ```

Everything up to here is free: the build, the snapshot, the stack, the health check and the demo page loading. Asking a question calls a model and costs a little. Put an LLM key in `.env` (`ASKFOLIO_LLM_API_KEY`, an OpenRouter key with the default settings; `docs/10-configuration-reference.md` section 2.2 lists the alternatives), then restart the service with `docker compose -f deploy/docker-compose.yml up -d`. The example file caps the day's spend at 0.50 USD. A snapshot with a `private` project (`make-fixture-snapshot.mjs snapshot --with-private`, into an empty `snapshot/`) also needs the judge key, `ASKFOLIO_JUDGE_API_KEY`. Stop the stack with `docker compose -f deploy/docker-compose.yml down`.

Building a snapshot of your own projects is the operator guide's path, [`docs/12-operator-guide.md`](docs/12-operator-guide.md). To deploy from a checkout to Fly.io and Convex, `deploy/.env.owner.example` is the template of the deployment's identifiers, and `node scripts/readiness-check.mjs` checks the setup ([`deploy/OWNER-ENVIRONMENT.md`](deploy/OWNER-ENVIRONMENT.md)).

## Embed it in a site

Add the script and the element to any page of the portfolio:

```html
<script type="module" src="/assets/askfolio-chat.js" async></script>

<askfolio-chat
  service-url="https://askfolio.example.dev"
  scope="all"
  lang="en"
  contact-url="/contact"></askfolio-chat>
```

Open the chat from a project page with a scope and a pre-filled draft; the draft is never sent without the visitor's action:

```js
await customElements.whenDefined("askfolio-chat");
document.querySelector("askfolio-chat").open({
  scope: "project:my-project",
  draft: "What was the hardest technical problem in this project?",
});
```

`askfolio-chat.js` is one file, attached to each [GitHub release](https://github.com/DayriseA/askfolio/releases), or built from the repository (`packages/widget/dist/askfolio-chat.js`). Serve it from your own site, never from the Askfolio service, so that the widget can still show its unavailable state when the service is down. There is no npm package.

A site that wants its own chat interface uses the headless client instead: `askfolio-client.js` handles the service's health, Turnstile, the session, the streamed answers and job offers, and `askfolio-markdown.js` renders answers safely. The site draws everything, and owns the AI disclosure, safe rendering, its degraded states and accessibility.

## Where to read next

- Integrating the widget in a portfolio: [`docs/13-integration-guide.md`](docs/13-integration-guide.md).
- Building your own interface on the headless client: [`docs/14-headless-client.md`](docs/14-headless-client.md).
- Running your own instance: [`docs/12-operator-guide.md`](docs/12-operator-guide.md).
- Understanding the design: [`docs/02-architecture.md`](docs/02-architecture.md), then the decision records in [`docs/decisions/`](docs/decisions/README.md).
- Changing the code: [`AGENTS.md`](AGENTS.md).

| Document | Content |
|---|---|
| [AGENTS.md](AGENTS.md) | How to work in this repository: tooling, conventions, non-negotiable rules. |
| [docs/01-vision.md](docs/01-vision.md) | Problem, audiences, goals, non-goals, principles. |
| [docs/02-architecture.md](docs/02-architecture.md) | The anchor document: components, vocabulary, contracts and principles. |
| [docs/03-api-contract.md](docs/03-api-contract.md) | Every endpoint, schema, SSE event, error code and limit behaviour. |
| [docs/04-snapshot-and-manifest.md](docs/04-snapshot-and-manifest.md) | `askfolio.yaml`, `manifest.json`, `meta.json`, `lock.json`, filters, secret scan, cards, tiers, the owner image. |
| [docs/05-agent-runtime.md](docs/05-agent-runtime.md) | Prompt assembly, providers, tools, tool loop, validation layer, judge rubric, the state store, cost accounting, snapshot loading. |
| [docs/06-security-and-abuse.md](docs/06-security-and-abuse.md) | Threat model, Turnstile, sessions, quotas, budgets, PDF handling, privacy, disclosures. |
| [docs/07-maintainer-cli.md](docs/07-maintainer-cli.md) | Every `askfolio` command and the owner's workflows, including rollback and evaluation. |
| [docs/08-widget.md](docs/08-widget.md) | `<askfolio-chat>` API, states, copy, sanitisation, accessibility, integration recipe. |
| [docs/09-job-offer-analysis.md](docs/09-job-offer-analysis.md) | Job-offer inputs, PDF extraction, analysis flow, report schema, disclaimers. |
| [docs/10-configuration-reference.md](docs/10-configuration-reference.md) | Every `ASKFOLIO_*` variable with type, default and reader, and the bound on cost. |
| [docs/11-scope.md](docs/11-scope.md) | What the product covers, what is not planned, rejected approaches. |
| [docs/12-operator-guide.md](docs/12-operator-guide.md) | Operating Askfolio for an owner: projects, cards, build, local push, evaluation, deployment. |
| [docs/13-integration-guide.md](docs/13-integration-guide.md) | Embedding the widget in a portfolio, step by step, for a person or their coding agent. |
| [docs/14-headless-client.md](docs/14-headless-client.md) | Building a portfolio's own chat interface on the headless client, with what the site owns. |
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
scripts/           the development container's launcher, checks, development helpers
working_docs/      temporary work material, currently empty
```

## Status

Askfolio has run in production since November 2026. The [releases](https://github.com/DayriseA/askfolio/releases) carry each version's files, and [`CHANGELOG.md`](CHANGELOG.md) says what each one changes. It is feature-complete for its scope, which [`docs/11-scope.md`](docs/11-scope.md) states.

## License

MIT. See [LICENSE](LICENSE).
