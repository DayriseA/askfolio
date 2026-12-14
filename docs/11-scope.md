# 11 — Product scope and non-goals

This document states what Askfolio covers today, what is not planned and which approaches were considered and rejected. It summarises; each group names the document that owns its contract, and `docs/02-architecture.md` wins on any conflict. The decisions referenced as D<n> are recorded in `docs/decisions/`.

## 1. Current capabilities

### 1.1 `@askfolio/shared` (`packages/shared`)

Owner: `docs/02-architecture.md` sections 3.4 and 12.

- The scope grammar (`profile`, `all`, `project:<id>`) and the project id pattern.
- The Zod schemas of `askfolio.yaml`, `manifest.json`, `meta.json` and `lock.json` (`docs/04-snapshot-and-manifest.md`), of every API request and response and every SSE event payload (`docs/03-api-contract.md`), and of the job-offer report (`docs/09-job-offer-analysis.md`).
- The error codes with their HTTP status, the configuration schema of every `ASKFOLIO_*` variable and of the Convex environment, and the default of every limit (`docs/10-configuration-reference.md`).
- The `StateStore` interface and the schemas of the records it exchanges (D15).
- The version constants: the snapshot `formatVersion` values a release reads and the card prompt versions. The other prompts carry their version in their own front matter.
- Zod-free modules for the widget and the headless client, and `@askfolio/shared/node` (file hashing, the safe directory walk) for the service and the CLI.

### 1.2 `@askfolio/service` (`packages/service`)

**HTTP API** (`docs/03-api-contract.md`):

- `POST /v1/sessions`: Turnstile verification and a signed, short-lived anonymous session token.
- `POST /v1/chat`: a validated scope, quotas and budgets checked before any model call, an SSE stream, and server-side conversations bounded in turns; the client sends only the new message.
- `POST /v1/job-offer`: an offer pasted as text or uploaded as a PDF, analysed into a structured report.
- `GET /v1/health`: the service and snapshot versions, the budget level (never amounts), the state store state and the Turnstile site key.
- CORS restricted to an allowlist of exact origins; one JSON error body with the shared codes.

**Agent runtime** (`docs/05-agent-runtime.md` sections 1 to 4, 6 and 7; D3):

- A byte-stable prompt prefix (the common system prompt, then the scope block), with each provider's prompt caching.
- One or two model providers in a configured order, an OpenAI-compatible endpoint (OpenRouter by default) and Anthropic's Messages API, with failover from the first to the second.
- Three read-only tools, `list_files`, `search_files` and `read_file`, over a scope view with strict path resolution.
- A tool loop bounded in steps, bytes read, time and spend per question.
- Answers in the language of the visitor's message, and a `sources` event that lists the files read, names only.
- The job-offer analysis in phases over scope `all` (`docs/09-job-offer-analysis.md`), with PDF text extraction in a separate, bounded worker process and the offer discarded after the request.

**Validation layer** (`docs/05-agent-runtime.md` section 5, `docs/06-security-and-abuse.md` section 6; D8):

- Answers that touch a `private` project are buffered and checked by a deterministic pre-check and the judge (OpenAI Decisions API), paragraph by paragraph; an answer that does not pass is rewritten or refused.
- It fails closed: a check that cannot conclude ends the turn with `service_unavailable`, never with an unchecked answer.
- An optional observation mode (`ASKFOLIO_JUDGE_OBSERVE_PUBLIC`, off by default) judges streamed public answers after delivery and only logs the verdict.

**State and operations** (`docs/05-agent-runtime.md` sections 8 to 10, `docs/06-security-and-abuse.md`; D9, D15):

- State through `ConvexStateStore`, with atomic admission and end-of-turn writes.
- Degraded mode: when Convex is unreachable, an in-memory store under a reduced daily budget, then recovery with replay; `GET /v1/health` reports it.
- Cost ceilings: the provider's own limit outside the code, a daily budget in USD, a spend ceiling per visitor and per day, per-session and per-IP quotas, and a spend net per question; an Anthropic call can count a configured fraction of its cost.
- An anonymous question log, kept 30 days by default, with IPs hashed under a daily salt.
- The snapshot validated at startup, and an invalid configuration refused.

### 1.3 `@askfolio/state` (`packages/state`)

Owner: `docs/05-agent-runtime.md` section 8.

- `ConvexStateStore` and `MemoryStateStore`, checked by one conformance suite.
- The Convex schema, the functions, each gated by `ASKFOLIO_STATE_SECRET` or internal, the hourly retention cron and the committed `_generated` code.
- Tests over `convex-test`; no test calls a real deployment.

### 1.4 `@askfolio/cli` (`packages/cli`)

Owner: `docs/07-maintainer-cli.md`.

- `init`, and `project add|update|remove`: projects cloned at pinned commits with the owner's own git credentials.
- `card prepare` and `card check`: the inputs from which the owner's local coding agent writes each card from public prompts, and the CLI's checks of that card (D6).
- `build`: an incremental snapshot, with file filters, a secret and personal-data scan that fails the build, the owner's limits on what a card names, `index.md`, `manifest.json` and `lock.json`, and a diff of changed cards for review (`docs/04-snapshot-and-manifest.md`).
- `push --target fly:<app>`: the Convex functions, then the owner image built locally and deployed with `fly deploy`, then, when `ASKFOLIO_PUBLIC_URL` is set, a health check. `push --target local:<dir>`: the validated snapshot for the local stack.
- `eval` and `eval score`: the built-in case set, run on demand against a local service and graded by the owner's local agent, with an API grader as the fallback (D10).
- `log export`: the question log as JSON or CSV, read from the state store on the owner's machine.
- `guide`: the operator, integration and headless-client guides of the CLI's own version.

### 1.5 `@askfolio/widget` and the headless client (`packages/widget`)

Owners: `docs/08-widget.md`, `docs/14-headless-client.md`; D13, D14.

- `<askfolio-chat>`: one ES module with Shadow DOM, its attributes, the `open({ scope?, draft?, view? })` API, DOM events without message text, a health check on load and clean degradation, Turnstile and the session, the chat and job-offer streams, the report view, sanitised Markdown, the permanent AI disclosure, the visitor's share and limit messages, and French and English copy.
- The headless client, `askfolio-client.js`, and its Markdown entry, `askfolio-markdown.js`: the same transport with no visuals, for a site that builds its own interface.
- Both are files of the GitHub release of each version, or of a build of the repository; no npm package. The integrator serves them from their own site.

### 1.6 Deployment and development (`deploy/`, `examples/`, `scripts/`, `.github/`)

- The generic service image (`deploy/Dockerfile`): no owner content, no CLI, ripgrep, a non-root user and a version label (`docs/04-snapshot-and-manifest.md` section 9, `docs/06-security-and-abuse.md` section 7).
- The local stack (`deploy/docker-compose.yml`, `deploy/.env.example`): the generic image with a read-only snapshot, in-memory state, Turnstile test keys and the demo page (`docs/10-configuration-reference.md` section 6).
- `deploy/fly.toml.example` (one small machine that suspends when idle), `examples/askfolio.example.yaml` and the demo portfolio pages, for the widget and for the headless client.
- The development container (`node scripts/container.mjs`) and the tooling of `AGENTS.md`.
- Two workflows (D14): `checks.yml` runs lint, type check, tests and build, and builds the generic image, on every pull request and every push to `dev` and `main`; `release.yml` builds and publishes a release when its tag is pushed. No workflow runs the evaluation (D10).
- Automated tests use the AI SDK's mock model and never call a real provider or a real Convex deployment.

### 1.7 Documentation

- `README.md`, `AGENTS.md`, `CHANGELOG.md`, the specifications `docs/01-vision.md` to `docs/14-headless-client.md`, and the decision records in `docs/decisions/`.
- The operator, integration and headless-client guides (`docs/12` to `docs/14`), which `askfolio guide` prints.
- The notices an integrator displays, the disclosure that the local agent writing the cards sends project content to its model provider included (`docs/06-security-and-abuse.md` section 10).

## 2. Not planned

Each item below would need its own decision record before any implementation.

| Item | Why it is absent | What it would take |
|---|---|---|
| **URL fetching for job offers** | Text and PDF cover the need, and fetching arbitrary URLs from the service opens a web-security surface (D11). | A hardened fetcher: SSRF protection (no private or link-local addresses, DNS rebinding checks), bounded redirects, size and time limits, content-type checks, and isolation comparable to the PDF worker. |
| **Automated snapshot builds** | The snapshot is built on the owner's machine, where the git credentials and the local agent that writes the cards live (D4, D6). | A pipeline with read access to every project repository, a place for the agent that writes the cards, and a step where the owner reviews them before a push. |
| **Generic fallback judge** | The judge is a security component and is fixed to the OpenAI Decisions API (D8). | A judge behind the OpenAI-compatible endpoint (structured output), usable when the Decisions API is unavailable or unwanted, measured against the same evaluation cases. |
| **Postgres `StateStore`** | Convex fits, and degraded mode covers its outages (D15). | A third implementation on Postgres (for example Neon's free plan in Frankfurt) that passes the same conformance suite, with its own retention job, since Postgres has no scheduled functions. |
| **Standby second machine** | The Fly proxy wakes the nearest machine, and no automatic failover on a failed start is documented; a region outage has a manual runbook instead (D15, `docs/07-maintainer-cli.md` section 3.10). | A second stateless machine in another region; no code change. |
| **Owner alerts** | No design: whether, when and how the owner is told of events such as budget exhaustion or abuse is undecided. | A design first, then a decision record. |

## 3. Rejected approaches

| Approach | Reason |
|---|---|
| RAG and embeddings | In the owner's experience RAG degrades results; the corpus is small enough for agentic retrieval with read-only tools (D1). |
| Coding-agent harnesses as runtime (Claude Agent SDK, Codex, pi, OpenClaw) | Built for a trusted operator, not anonymous visitors; heavy per-session processes and tools that must be disabled rather than never existing (D2). |
| Micro-VM sandbox | Without a shell or code execution there is nothing to contain; a hardened container suffices, and the PDF worker is isolated separately. |
| Derived static views (trees, signatures, metrics) | Cards cover basic questions and the agent explores the rest; traffic is too low to justify the optimisation (D1). |
| Fingerprint filter on outputs | Disguised and verbatim code are covered by the judge rubric (D8). |
| Canaries in private repositories | Projects that would need them are `summary-only`, with no code on the host (D5). |
| MCP endpoint | Not wanted by the owner. |
| `llms.txt` | Belongs to the portfolio site, not to the agent. |
| EU-only inference | Not required; the provider remains the owner's configuration choice. |
| Test battery in CI on every commit | Evaluation costs money and is only meaningful on model or prompt changes; it runs on demand (D10). |
| Contact capture in conversation | Contact belongs to the portfolio site; the widget only links to `contact-url` (D12). |
| Scope-language passthrough (sending the widget's `lang` to the agent) | The agent answers in the language of the visitor's message; `lang` controls the UI chrome only (D7). |
| Unanswered-question alerts | The anonymous question log is enough to spot gaps (D12). |
| Agentic API card writer | A tool loop of our own in the CLI writing cards through the configured LLM provider: a second agent harness to build and secure inside the CLI, to replace the coding agent the owner already runs (D6). |
