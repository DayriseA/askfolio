# 11 — Roadmap

This document fixes the V1 scope, what follows it (V1.1 and the headless client), the backlog and the ideas that were considered and rejected. It derives from the agreed V1 scope recorded in `docs/decisions/` and from `docs/02-architecture.md`, which wins on any conflict. A V1 item is done when it meets the contract in its owning document and is covered by tests.

## 1. V1 scope

### 1.1 `@askfolio/shared` (`packages/shared`)

- [ ] Scope grammar (`profile`, `all`, `project:<id>`) with the project id pattern `^[a-z0-9][a-z0-9-]{0,63}$`, parser and Zod schema.
- [ ] Zod schemas for `askfolio.yaml`, `manifest.json`, `meta.json` and `lock.json`, including `formatVersion` (owner: `docs/04-snapshot-and-manifest.md`).
- [ ] Zod schemas for every API request and response, and for every SSE event payload (`progress`, `delta`, `message`, `sources`, `result`, `error`, `done`) (owner: `docs/03-api-contract.md`).
- [ ] Job-offer report schema (owner: `docs/09-job-offer-analysis.md`).
- [ ] Error code enum, exactly the list of `docs/02-architecture.md` section 12: `invalid_request`, `invalid_scope`, `turnstile_failed`, `unauthorized`, `origin_not_allowed`, `not_found`, `conversation_limit`, `rate_limited`, `budget_exhausted`, `payload_too_large`, `unsupported_media_type`, `document_unreadable`, `service_unavailable`, `internal_error`, each with its HTTP status (owner: `docs/03-api-contract.md`).
- [ ] Configuration schema for every `ASKFOLIO_*` variable, with defaults for every limit, and the Convex environment schema `convexEnvSchema` (owner: `docs/10-configuration-reference.md`).
- [ ] Version constants: supported snapshot `formatVersion`, system prompt version, judge rubric version, card prompt version.

### 1.2 `@askfolio/service` (`packages/service`)

HTTP API:

- [ ] `POST /v1/sessions`: Turnstile verification, signed anonymous short-lived `af1.` session token (format in `docs/03-api-contract.md`), per-IP counters.
- [ ] `POST /v1/chat`: session check, scope validation against the current `manifest.json`, rate limits, daily budget, SSE streaming; server-side conversations (id issued by the service in the `done` event, one session and one scope per conversation, bounded turns, a turn saved only after its `message` event is fully sent, the client sends only the new message).
- [ ] `POST /v1/job-offer`: pasted text or PDF upload, size limits, SSE with a final `result` event, or a `message` event with `validation: "refused"` when the analysis is refused.
- [ ] `GET /v1/health`: service version, loaded snapshot version and `formatVersion`, budget state (`ok`, `near_limit` or `exhausted`, never amounts), state store state (`ok` or `degraded`), Turnstile site key.
- [ ] CORS restricted to `ASKFOLIO_ALLOWED_ORIGINS`; JSON error body with codes from `@askfolio/shared`.
- [ ] SSE headers sent immediately, comment keepalive every 15 seconds, client IP from `Fly-Client-IP` when present; `progress` payload `{ stage, tool?, path? }`; streaming policy of `docs/02-architecture.md` section 8 (switch to buffered mode when a tool call touches a private project's files).

Agent runtime:

- [ ] Prompt assembly: segment 1 common system prompt (byte-identical), segment 2 scope block, then the conversation; nothing variable before segment 2.
- [ ] Explicit `@ai-sdk/openai-compatible` provider instance (Vercel AI SDK 7, never a bare model string) from `ASKFOLIO_LLM_BASE_URL`, `ASKFOLIO_LLM_API_KEY`, `ASKFOLIO_LLM_MODEL`; provider-specific cache markers through provider options.
- [ ] Scope views with strict path resolution (`realpath`, refusal of anything outside the allowed roots, refusal of symlinks).
- [ ] Tools `list_files`, `search_files` (ripgrep subprocess with time limit, result cap, restricted regex), `read_file` (windowed, bounded).
- [ ] Bounded tool loop (max steps, max tokens); per-turn record of project ids whose `files/` were touched.
- [ ] System prompt instructs answering in the language of the visitor's message.
- [ ] Sources event listing the scope block file and the files read; names only, for every tier, never content.
- [ ] Job-offer flow over scope `all` with structured output and the mandatory human-review notice.
- [ ] PDF text extraction in a separate worker process with memory and time limits; the file is discarded after extraction.

Validation layer:

- [ ] Policy: judge applies when the scope is a `private` project or when the turn touched any `private` project's `files/`; never for `summary-only`.
- [ ] Buffering instead of streaming when the judge applies; only `progress` events are streamed.
- [ ] Deterministic pre-check (code blocks, syntax heuristics) before the judge.
- [ ] Judge call to the OpenAI Decisions API with the versioned rubric (raw code and disguised reconstruction).
- [ ] Rewrite loop with the rejection reason, bounded attempts, then a fixed refusal message.
- [ ] Judge fails closed: an error or an unreachable judge ends the turn with the error `service_unavailable`, never an unchecked answer (D28; the fixed refusal is for exhausted rewrites). The judge receives only the candidate answer and the rubric.

State and operations:

- [ ] State through the `StateStore` interface of `@askfolio/shared`, implemented in `@askfolio/state`: `ConvexStateStore` in production, admission and end-of-turn writes as one atomic mutation each (owner: `docs/05-agent-runtime.md` section 8).
- [ ] Degraded mode: switch to `MemoryStateStore` when Convex fails or times out, degraded daily budget, background probe and recovery with ledger replay, `state` in health (D20).
- [ ] Daily budget in USD (`ASKFOLIO_DAILY_BUDGET_USD`), reset at 00:00 UTC, refusing new agent work when reached.
- [ ] Anonymous question log with configurable retention (default 30 days); IPs hashed with a daily salt before leaving the service.
- [ ] Snapshot loading at startup from the read-only `ASKFOLIO_SNAPSHOT_DIR`: validation, refusal of an unsupported `formatVersion` (health `snapshot: null`), fatal startup for a snapshot with a `private` project when `ASKFOLIO_JUDGE_API_KEY` is not set.
- [ ] Startup refuses an invalid configuration (Zod validation).

### 1.3 `@askfolio/state` (`packages/state`)

- [ ] `StateStore` interface, `ConvexStateStore` (over `ConvexHttpClient`, with a pluggable caller) and `MemoryStateStore`.
- [ ] Convex schema, functions (`salts`, `sessions`, `turns`, `spend`, `question_log`, `health`) and committed `_generated` code; every public function gated by `ASKFOLIO_STATE_SECRET`, retention internal, no HTTP actions.
- [ ] Hourly retention cron (`crons.ts`) applying the rules of `docs/05-agent-runtime.md` section 8.4, in batches.
- [ ] `convex-test` tests for every function, including secret rejection; one conformance suite run against both implementations; no test calls a real Convex deployment.

### 1.4 `@askfolio/cli` (`packages/cli`)

- [ ] `askfolio init`: creates `askfolio.yaml`, `profile/PROFILE.md` and `.askfolio/`.
- [ ] `askfolio project add|update|remove`: clone at the configured ref using the owner's git credentials, pin the commit, never touch other projects.
- [ ] `askfolio build`: incremental per project (rebuild when the commit, tier, filter rules or their version, card prompt version or owner card overrides change), `--force`; filters (no `.git`, symlinks, binaries, lockfiles, dependency directories, oversized files); secret scan that fails the build; `CARD.md` from versioned public prompts, written by a local agent (section 2, D23); `summary-only` files dropped from the build; `index.md`, `manifest.json`, `lock.json`; diff of changed cards printed for review.
- [ ] `askfolio push --target fly:<app>`: validation, reproducible `snapshot.tar`, base image version check, `convex deploy` of the state functions, then `fly deploy --local-only --ha=false` of the owner image to the app's private registry, health verification.
- [ ] `askfolio push --target local:<dir>`: validated snapshot written into a directory mounted read-only by docker compose.
- [ ] `askfolio eval`: on-demand evaluation battery (answer quality, scope behaviour, private-code leakage), run manually after a model or prompt change; built-in cases in `packages/cli/eval/cases.yaml`, overridden by `--cases`.
- [ ] `askfolio log export`: reads the question log from the state store on the owner's machine (`ASKFOLIO_STATE_URL`, `ASKFOLIO_STATE_SECRET`) and outputs JSON or CSV; no service API endpoint.

### 1.5 `@askfolio/widget` (`packages/widget`)

- [ ] `<askfolio-chat>` custom element, one ES module, Shadow DOM.
- [ ] Distributed as a file of the GitHub release of each version, from `v0.2.0` on, or built from the repository at a commit without a release, with no npm package (D30); served by the integrator from their own static site, never by the service.
- [ ] Attributes `service-url`, `scope`, `lang` (`fr` or `en`, chrome only), `contact-url`, `privacy-url`, `no-launcher`, `hide-when-unavailable`.
- [ ] JavaScript API `open({ scope?, draft?, view? })`, `close()` and a read-only `state`; a draft is never sent without the visitor's action.
- [ ] DOM events `askfolio:open`, `askfolio:close`, `askfolio:statechange`, `askfolio:message`, `askfolio:error`, never carrying message text.
- [ ] Health check on load; disabled state with contact link, or hidden, when unavailable or budget exhausted.
- [ ] Turnstile token acquisition and session handling.
- [ ] SSE client for chat and job-offer, including buffered `progress` states and the job-offer report view.
- [ ] Markdown rendering with sanitisation: no raw HTML, no images, `http(s)` links only.
- [ ] Permanent "AI assistant" disclosure; polite limit messages with the contact link.
- [ ] French and English UI strings.

### 1.6 Deployment and development (`deploy/`, `examples/`)

- [ ] `deploy/Dockerfile`: generic service image without owner content and without the CLI, ripgrep available, non-root user, OCI version label.
- [ ] `deploy/.env.example` (owner of the values: `docs/10-configuration-reference.md`).
- [ ] `deploy/docker-compose.yml`: generic image with the snapshot directory mounted read-only at `/snapshot`, in-memory state by default, Turnstile test keys, demo page.
- [ ] `examples/portfolio-demo/`: static page embedding the widget with buttons that call `open({ scope, draft })`.
- [ ] Example manifest `examples/askfolio.example.yaml`.
- [ ] `deploy/fly.toml.example`: one shared-cpu-1x machine, `primary_region = "cdg"`, 512 MB, no volume, `auto_stop_machines = "suspend"`, a single machine.
- [ ] Workspace tooling: pnpm workspaces, TypeScript strict, Node 26, Vitest, Biome (`AGENTS.md`). The workflow `checks.yml` runs lint, type check, tests and build, and builds the generic image, on every pull request and every push to `dev` and `main`; `release.yml` builds and publishes a release when its tag is pushed (D32).
- [ ] Automated tests use the Vercel AI SDK mock model and never call a real provider or a real Convex deployment.
- [ ] One manual trial on Fly.io before release: suspend and resume, a deploy of a new owner image, a rollback to the previous image, the region runbook (`fly machine clone` with `cdg,eu`; the clone keeps the `fly_platform_version` metadata and a later `fly deploy` still updates it), and degraded mode with Convex unreachable.

### 1.7 Documentation (`docs/`, root)

- [ ] `README.md`, `AGENTS.md`, `CLAUDE.md`.
- [ ] `docs/01-vision.md` to `docs/11-roadmap.md`.
- [ ] `docs/decisions/` with D1 to D20 and an index.
- [ ] Integration recipe for the widget, including the CSP entries to add (owner: `docs/08-widget.md`).
- [ ] Deployment notes the owner must handle: AI disclosure, fit-analysis disclaimer, privacy notice, including the disclosure that the local agent writing the cards sends private and summary-only content to its model provider (owner: `docs/06-security-and-abuse.md`).

## 2. V1.1: cards written by a local agent (after V1)

Not part of the V1 checklist above, which V1's definition of done (`AGENTS.md`) refers to: these items come after V1, decided in D21 and D23. An item is done when it meets its owning document and is covered by tests.

- [ ] `askfolio card prepare`: the fetch, filter and scan of `build`, then the filtered copy, the computed inputs, the tier's public prompt and the card's JSON Schema under `.askfolio/cards/<id>/`, for a local agent to write `card.json` (owner: `docs/04-snapshot-and-manifest.md` section 6.7, `docs/07-maintainer-cli.md` section 2.9).
- [ ] `askfolio card check`: the build's deterministic card checks on `card.json`, every error reported with its field, `--json`, no workspace lock (owner: `docs/07-maintainer-cli.md` section 2.10).
- [ ] `askfolio build`: each card it must write taken from its prepared directory, without any model call; a missing or stale card refused (owner: `docs/07-maintainer-cli.md` section 2.5, `docs/04-snapshot-and-manifest.md` section 6.6).
- [ ] Optional `evidence` in the card schema; card prompts that describe the prepared directory (owner: `docs/04-snapshot-and-manifest.md` sections 6.2 and 6.3).
- [ ] Card provenance: `cardSource` in `meta.json`, `lock.json` and the card record, the provenance line of `CARD.md`, checked by the snapshot validator (owner: `docs/04-snapshot-and-manifest.md` sections 3.1, 3.3 and 6.4).
- [x] Operator guide `docs/12-operator-guide.md`, pointed to from `AGENTS.md`, printed by `askfolio guide`; `askfolio init` creates no agent instruction file (owner: `docs/07-maintainer-cli.md` sections 2.1 and 2.11).

## 3. Headless client (after V1)

Not part of the V1 checklist above: a second way to integrate Askfolio, next to the widget, for an integrator who builds their own chat interface, decided in D22. The widget stays the option that needs no code. An item is done when it meets its owning document and is covered by tests.

- [x] Transport modules free of zod, which the widget imports with no change of its behaviour: health, session, Turnstile rendered into a container the caller gives, the SSE stream, the upload with failure codes instead of labels (owner: `docs/08-widget.md`, `docs/14-headless-client.md`).
- [x] A small client class with no visuals: session token, limits and conversation id, one resend on `401` and on `404 not_found`, typed failures, abort; the session kept in `sessionStorage` with memory as the fallback, never in `localStorage` or cookies (owner: `docs/14-headless-client.md`, `docs/03-api-contract.md` sections 4.2 and 11).
- [x] A separate Markdown entry with the widget's allowlist and bounds (owner: `docs/14-headless-client.md`).
- [x] A second build output inside `packages/widget`, with no custom element, importable under Node, with its own printed size; `askfolio-chat.js` stays one file (owner: `docs/14-headless-client.md`).
- [x] The guide `docs/14-headless-client.md`, a fork at the top of `docs/13-integration-guide.md`, `askfolio guide headless` and a reference example (owner: `docs/07-maintainer-cli.md` section 2.11 for the command).

## 4. Backlog

Not in V1. Each item needs its own decision before implementation.

| Item | Description |
|---|---|
| **URL fetching for job offers** | Accept a job-offer URL in addition to text and PDF. Requires a hardened fetcher: SSRF protection (no private or link-local addresses, DNS rebinding checks), bounded redirects, size and time limits, content-type checks, and isolation comparable to the PDF worker. Deferred by D15. |
| **CI pipeline** | What remains: automated snapshot builds (D3 deferred CI/CD). Done, with the limits every workflow keeps (D32): lint, type check, unit tests, build and the build of the generic image on every pull request and every push to `dev` and `main` (`checks.yml`), and the build and publication of a release on its tag (`release.yml`). No workflow runs the evaluation battery (D8). |
| **Generic fallback judge** | A judge implementation behind the OpenAI-compatible endpoint (structured output), usable when the Decisions API is unavailable or unwanted. Excluded from V1 by D14. |
| **Postgres `StateStore`** | A third `StateStore` implementation on Postgres (for example Neon's free plan in Frankfurt), the documented fallback if Convex stops fitting. Passes the same conformance suite; needs its own retention job, since Postgres has no scheduled functions. D19. |
| **Standby second machine** | A second stateless machine in another region. Rejected for V1 because the Fly proxy wakes the nearest machine and no automatic failover on a failed start is documented; adding one later needs no code change. D18. |
| **Owner alerts** | Open question, no design. Whether, when and how the owner is notified of events such as budget exhaustion or abuse is undecided. A Grafana-to-Discord route was mentioned once as a possibility and nothing more. |

## 5. Rejected ideas

| Idea | Reason |
|---|---|
| RAG and embeddings | The owner's experience is that RAG degrades results; the corpus is small enough for agentic retrieval with read-only tools (D1). |
| Coding-agent harnesses as runtime (Claude Agent SDK, Codex, pi, OpenClaw) | Built for a trusted operator, not anonymous visitors; heavy per-session processes and tools that must be disabled rather than never existing. |
| Micro-VM sandbox | Without a shell or code execution there is nothing to contain; a hardened container suffices and the PDF worker is isolated separately. |
| Derived static views (trees, signatures, metrics) | Cards cover basic questions and the agent explores the rest; traffic is too low to justify the optimisation (D5). |
| Fingerprint filter on outputs | Disguised and verbatim code are covered by the judge rubric (D11). |
| Canaries in private repositories | Projects that would need them are `summary-only`, with no code on the host (D12). |
| MCP endpoint | Not wanted by the owner. |
| `llms.txt` | Belongs to the portfolio site, not to the agent. |
| EU inference | Not important to the owner; the provider remains a configuration choice. |
| Test battery in CI on every commit | Evaluation costs money and is only meaningful on model or prompt changes; it runs on demand (D8). |
| Contact capture in conversation | Contact belongs to the portfolio site; the widget only links to `contact-url` (D17). |
| Scope-language passthrough (sending the widget `lang` to the agent) | The agent answers in the language of the visitor's message; `lang` controls UI chrome only (D16). |
| Unanswered-question alerts | Not wanted in V1; the anonymous question log is enough to spot gaps (D17). |
| Agentic API card writer | A tool loop of our own in the CLI writing cards through the configured LLM provider: a second agent harness to build and secure inside the CLI, across the boundary between `service` and `cli`, to replace the coding agent the owner already runs (D23). |
