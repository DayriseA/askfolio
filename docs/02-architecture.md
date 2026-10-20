# 02 — Architecture

This is the anchor document. It fixes the vocabulary, the component boundaries, the names of the moving parts and the contracts that every other document reuses. When another document and this one disagree, this one wins and the other one must be fixed.

Decisions behind this design are recorded in `docs/decisions/`.

## 1. What Askfolio is

Askfolio is a self-hostable AI agent for personal portfolio websites. A visitor of the portfolio, typically a recruiter, chats with the agent about the owner: their profile and career, each showcased project, and the fit between the owner and a job offer the visitor pastes or uploads.

Three properties shape everything:

1. **The portfolio stays a plain static site.** Askfolio is a separate service plus an embeddable widget. If the service is down, the portfolio works and the widget hides itself or shows an "unavailable" state.
2. **The agent explores a read-only snapshot.** It has three tools, list, search and read, over a snapshot of the owner's content that was built on the owner's machine and shipped to the host. The running service never holds git credentials, never writes to the snapshot, and never executes code.
3. **Calculated risk, by tiers.** Each project is `public`, `private` or `summary-only`. Private projects can be explored by the agent but no source code reaches the visitor, enforced by a judge model before the answer is sent. Summary-only projects exist at runtime only as a generated card, with no code on the host at all.

## 2. Glossary

| Term | Meaning | French term |
|---|---|---|
| **Owner** | The person whose portfolio it is. Also the maintainer of their Askfolio deployment. | propriétaire, mainteneur |
| **Visitor** | Anonymous user of the portfolio who talks to the agent. | visiteur, recruteur |
| **Integrator** | Whoever embeds the widget in a site. Usually the owner. | intégrateur |
| **Service** | The HTTP server (`packages/service`). Runs the API, the agent runtime, the validation layer and the state store. | service, harnais |
| **Agent runtime** | The loop inside the service that calls the LLM with tools until it produces an answer. Built on the Vercel AI SDK with an explicit `@ai-sdk/openai-compatible` provider instance; a bare model string is never used, because it would route through the Vercel AI Gateway. | boucle d'agent, runner |
| **Widget** | The `<askfolio-chat>` web component (`packages/widget`) embedded in the portfolio. | widget |
| **CLI** | The `askfolio` command (`packages/cli`) the owner runs on their own machine to build and ship the snapshot. The same binary also runs `snapshot apply` on the host. | commande du mainteneur |
| **Snapshot** | The read-only directory tree the agent explores: profile, project cards, project files, index, manifest. Built by the CLI, shipped to the host. | snapshot |
| **Snapshot store** | The directory on the host that holds snapshot versions and a pointer to the current one. | — |
| **Manifest (config)** | `askfolio.yaml`, the owner's declaration of profile and projects. Lives on the owner's machine. | manifeste |
| **Manifest (resolved)** | `manifest.json` inside a snapshot: the resolved form, with pinned commits and build metadata. | manifeste résolu |
| **Project** | One showcased piece of work, usually one git repository. Identified by a `project id`. | projet, repo |
| **Tier** | `public`, `private` or `summary-only`. Governs what the agent can read and what the visitor can receive. | niveau |
| **Card** | `CARD.md`, a generated markdown summary of one project, written by an LLM at build time from a public prompt. | fiche |
| **Profile** | `PROFILE.md`, written by the owner. Career, CV, how they work. | fiche profil, CV |
| **Index** | `index.md`, generated list of all projects with one line each, used when the scope is `all`. | index |
| **Scope** | What a conversation is about: `profile`, `project:<id>` or `all`. Sent by the widget with every request, validated by the service. | scope, périmètre |
| **Scope view** | The virtual, read-only file tree the agent sees for a given scope. | racines autorisées |
| **Judge** | A decision model that checks an answer before it is sent to the visitor. V1: OpenAI Decisions API. | juge |
| **Validation layer** | The step between the agent's final answer and the visitor: deterministic pre-check, judge, rewrite loop. | couche de validation |
| **Session** | An anonymous, signed, short-lived token obtained after a Turnstile check. Required for chat and job-offer requests. | session |
| **Daily budget** | A configured spend ceiling per UTC day. When reached, the service refuses new agent work until the next day. | budget journalier, coupe-circuit |
| **Question log** | Anonymous record of questions asked, for the owner. | journal anonyme des questions |

## 3. Components

```mermaid
flowchart LR
  subgraph Browser["Visitor's browser"]
    P[Static portfolio page]
    W["&lt;askfolio-chat&gt; widget"]
    P -- "open({scope, draft})" --> W
  end

  subgraph Host["Host (Fly.io machine, one container)"]
    API[HTTP API]
    RT[Agent runtime]
    VAL[Validation layer]
    ST[(SQLite state)]
    SS[(Snapshot store)]
    API --> RT --> VAL --> API
    RT -- list/search/read --> SS
    API --> ST
  end

  subgraph External["External services"]
    LLM["LLM provider\n(OpenAI-compatible API, OpenRouter by default)"]
    JUDGE["Judge\n(OpenAI Decisions API)"]
    TS["Cloudflare Turnstile"]
  end

  subgraph OwnerMachine["Owner's machine"]
    CLI["askfolio CLI"]
    CFG["askfolio.yaml + PROFILE.md"]
    REPOS["git repositories\n(public and private)"]
    CLI --> CFG
    CLI --> REPOS
  end

  W -- "HTTPS + SSE" --> API
  W -- "token" --> TS
  API -- "verify" --> TS
  RT --> LLM
  VAL --> JUDGE
  CLI -- "build cards" --> LLM
  CLI -- "push archives, apply" --> SS
```

### 3.1 Widget (`packages/widget`)

- A single custom element, `<askfolio-chat>`, delivered as one ES module script. Shadow DOM for style isolation.
- Distribution: published as the npm package `@askfolio/widget` (file `dist/askfolio-chat.js`) and as a GitHub release asset. The integrator serves the script from their own static site. The service never serves the widget, so the widget can render its unavailable state when the service is down.
- Attributes: `service-url`, `scope` (default scope, default `all`), `lang` (`fr` or `en`, UI chrome only), `contact-url` (shown when limits are reached or the service is off), `privacy-url`, `no-launcher` (no floating button; the site opens the widget through the API), `hide-when-unavailable`.
- JavaScript API: `open({ scope?, draft?, view? })` opens the panel with an optional scope override, a pre-filled draft the visitor must confirm, or the job-offer view. `close()`. A read-only `state` property. Nothing is ever sent without the visitor's action.
- DOM events: `askfolio:open`, `askfolio:close`, `askfolio:statechange`, `askfolio:message`, `askfolio:error`. Event payloads never contain message text.
- On load, it calls `GET /v1/health`, which also provides the Turnstile site key. If unreachable or the budget is exhausted, it renders a disabled state with the contact link, or hides itself when `hide-when-unavailable` is set.
- Renders markdown from the agent with a sanitizer: no raw HTML, no images, links restricted to `http(s)`.
- Shows an "AI assistant" disclosure permanently.
- Talks only to the service. It never holds API keys.

Details: `docs/08-widget.md`.

### 3.2 Service (`packages/service`)

One Node.js process, one container. Four internal parts:

- **HTTP API.** Sessions, chat, job-offer, health. Listens on `ASKFOLIO_PORT` (default 8787). CORS restricted to an allowlist of exact origins. Streams with Server-Sent Events. Conversations are stored server-side, bounded, keyed by a `conversationId` that belongs to one session and one scope; the client sends only the new message. `GET /v1/health` is public and returns the service version, the current snapshot version and `formatVersion`, the budget state (never amounts) and the Turnstile site key. Contract: `docs/03-api-contract.md`.
- **Agent runtime.** Builds the prompt for the scope, runs the tool loop with the LLM, collects which files were read. Built on the Vercel AI SDK with an OpenAI-compatible provider. Details: `docs/05-agent-runtime.md`.
- **Validation layer.** Decides whether an answer must be checked, runs the deterministic pre-check and the judge, drives the rewrite loop, and decides between streaming and buffering. Details: `docs/05-agent-runtime.md` and `docs/06-security-and-abuse.md`.
- **State store.** SQLite on the persistent volume: sessions, conversations, rate counters, spend ledger, question log. One writer, one process. Details: `docs/05-agent-runtime.md`.

The service reads the snapshot store from `ASKFOLIO_DATA_DIR/snapshots/` and the database from `ASKFOLIO_DATA_DIR/db/`. It watches the `current` pointer and swaps snapshots atomically without a restart.

### 3.3 CLI (`packages/cli`)

Runs on the owner's machine with the owner's normal git credentials. Commands: `init`, `project add|update|remove`, `build`, `push`, `eval`. Host-side commands, run through `fly ssh console` or inside the local container: `snapshot apply`, `snapshot list`, `snapshot rollback <version>`, `log export` (reads the question log from SQLite; there is no API endpoint for it). Details: `docs/07-maintainer-cli.md`.

The build never runs on the host. The host never sees a git token. The `eval` command ships with a built-in case set in `packages/cli/eval/cases.yaml`; `--cases` overrides it.

### 3.4 Shared (`packages/shared`)

Types, Zod schemas and constants used by the three others: scope grammar, manifest schemas, API request and response schemas, SSE event schemas, config schema, limits defaults. Any contract that two packages share is defined here once.

### 3.5 External dependencies

| Dependency | Role | Replaceable? |
|---|---|---|
| LLM provider behind an OpenAI-compatible API | The main agent model, and card generation in the CLI. Default: OpenRouter with `deepseek/deepseek-v4.1-flash-1017`. | Yes, by configuration only. Any OpenAI-compatible endpoint. |
| OpenAI Decisions API | The judge. | Fixed in V1. A generic judge is in the backlog. |
| Cloudflare Turnstile | Bot check at session creation. Test keys exist for development. | Not in V1. |
| Fly.io | Hosting. One machine, one volume, suspend when idle. | The service is a plain container; only `push --target fly` is Fly-specific. |

## 4. Repository layout

```
askfolio/
  AGENTS.md                      guide for AI coding agents
  CLAUDE.md                      two-line pointer to AGENTS.md
  README.md
  package.json                   pnpm workspace root
  packages/
    shared/                      @askfolio/shared   types, schemas, constants
    service/                     @askfolio/service  the HTTP service
      prompts/                   system prompt and judge rubric, versioned text files
    cli/                         @askfolio/cli      the askfolio command
      prompts/                   card generation prompts, versioned, public
      eval/cases.yaml            built-in evaluation and attack cases
    widget/                      @askfolio/widget   <askfolio-chat>
  examples/
    portfolio-demo/              static page that embeds the widget, used in dev
    askfolio.example.yaml        example manifest
  deploy/
    Dockerfile                   service image; includes ripgrep and the CLI for host-side commands
    docker-compose.yml           local development
    fly.toml.example             reference Fly configuration
    .env.example
  docs/
    01-vision.md … 11-roadmap.md
    decisions/                   one short ADR per decision
```

Proposed tooling defaults, to be confirmed in `AGENTS.md`: pnpm workspaces, TypeScript strict, Node 26, Vitest, Biome for lint and format.

## 5. Content model

### 5.1 On the owner's machine

```
<workspace>/
  askfolio.yaml                  the manifest (config): profile path, projects, tiers, sources, refs
  profile/
    PROFILE.md                   written by the owner
  .askfolio/
    cache/                       git clones, reused between builds
    snapshot/                    the last built snapshot (same layout as on the host)
    lock.json                    pinned commit per project, card prompt version used
```

### 5.2 Snapshot layout (identical on the owner's machine and on the host)

```
<snapshot>/
  manifest.json                  resolved manifest: formatVersion, builtAt, projects[]
  index.md                       generated: one line per project, used for scope `all`
  profile/
    PROFILE.md
  projects/
    <id>/
      CARD.md                    generated card
      meta.json                  id, title, tier, source, commit, builtAt, cardPromptVersion
      files/                     the filtered repository content; absent for summary-only
```

Rules:

- `formatVersion` is an integer. The service refuses a snapshot whose `formatVersion` it does not support and keeps serving the previous one.
- A project directory is immutable once built. Updating a project replaces its directory; untouched projects are reused as they are.
- No symlinks, no `.git`, no files above a configured size, no secrets (the build fails if the scanner finds any), no binaries, no lockfiles, no dependency directories. The full filter list is in `docs/04-snapshot-and-manifest.md`.
- Everything under `projects/<id>/files/` of a `public` project may be quoted to a visitor. Everything under a `private` project's `files/` may be read by the agent but never quoted. A `summary-only` project has no `files/`.

### 5.3 Snapshot store on the host

```
<ASKFOLIO_DATA_DIR>/
  snapshots/
    current                      text file containing a version name, e.g. 20261020T151200Z
    versions/
      20261020T151200Z/          a complete snapshot
      20261019T090000Z/          the previous one, kept for rollback
    incoming/                    uploaded archives, consumed by `snapshot apply`
  db/
    askfolio.sqlite
```

`askfolio snapshot apply` builds a new version directory from the current one plus the incoming archives, reusing unchanged project directories by hard link, validates it, then rewrites `current` atomically. The service notices the change and swaps. In-flight requests finish on the version they started with. Old versions are pruned down to `ASKFOLIO_SNAPSHOT_KEEP_VERSIONS` (default 2), and a version that stopped being current less than ten minutes ago is never pruned, so in-flight requests cannot lose their files.

A snapshot that contains `private` projects is refused, at startup and at swap time, when `ASKFOLIO_JUDGE_API_KEY` is not configured: the previous version keeps serving and the error is logged. The judge is mandatory as soon as one private project exists.

In development, the same store lives in a bind-mounted `./data` directory and `askfolio push --target local:./data` runs `apply` locally. There is no code path that is Fly-only except the upload transport.

## 6. Scope and scope views

Scope grammar, defined once in `packages/shared`:

```
scope       = "profile" | "all" | "project:" project-id
project-id  = /^[a-z0-9][a-z0-9-]{0,63}$/
```

The service validates the scope against the current `manifest.json`. An unknown project id is a `400 invalid_scope`.

Each scope exposes a virtual file tree, the **scope view**, rooted at `/`. Paths in tool calls are always relative to it. Nothing outside the view exists for the agent.

| Scope | Scope view contents | Scope block in the prompt |
|---|---|---|
| `profile` | `profile/PROFILE.md` | `PROFILE.md` |
| `project:<id>` | `profile/PROFILE.md`, `projects/<id>/CARD.md`, `projects/<id>/files/**` (if any) | `CARD.md` of that project plus its `meta.json` summary |
| `all` | `index.md`, `profile/PROFILE.md`, `projects/*/CARD.md`, `projects/*/files/**` | `index.md` |

Path resolution is strict: the view maps virtual paths to real paths, canonicalises with `realpath`, and refuses anything that resolves outside the allowed roots. Symlinks do not exist in snapshots, and the resolver refuses them anyway.

## 7. The agent's tools

Exactly three, read-only, implemented by the service over the scope view:

| Tool | Input | Output | Notes |
|---|---|---|---|
| `list_files` | `path` (directory in the view), optional `depth` | entries with type and size | Paged, bounded entry count. |
| `search_files` | `query` (literal or regex), optional `path`, optional `glob` | matches with file, line number, line text | Backed by ripgrep as a subprocess with a time limit and a result cap. Regex features restricted to avoid catastrophic patterns. |
| `read_file` | `path`, optional `offset` and `limit` in lines | text with line numbers | Bounded; large files are read in windows. Binary files are refused at build time, so never present. |

The runtime records, per turn, the set of project ids whose `files/` were touched by any tool. That set drives the validation policy.

There is no shell, no code execution, no network tool, no write tool. If a future feature needs one, it is a new decision, not an extension.

## 8. Request flow: chat

```mermaid
sequenceDiagram
  participant V as Visitor (widget)
  participant A as API
  participant R as Agent runtime
  participant L as LLM provider
  participant J as Judge
  participant S as SQLite

  V->>A: POST /v1/sessions (Turnstile token)
  A->>S: create session, check IP counters
  A-->>V: session token

  V->>A: POST /v1/chat (token, scope, conversation, message)
  A->>S: check session, rate limits, daily budget
  A->>R: run(scope, conversation)
  R->>R: build prompt = common system block + scope block + conversation
  loop tool loop, bounded by max steps
    R->>L: chat completion with tools
    L-->>R: tool call or final answer
    R->>R: execute tool over the scope view, record touched projects
  end
  alt judge does not apply
    R-->>A: stream answer deltas
    A-->>V: SSE delta… message, sources, done
  else judge applies (private project touched)
    A-->>V: SSE progress events only
    R->>R: deterministic pre-check
    R->>J: predicate: contains code or disguised code?
    alt rejected
      R->>L: rewrite with the rejection reason (bounded retries)
    end
    R-->>A: final answer or canned refusal
    A-->>V: SSE message, sources, done
  end
  A->>S: spend ledger, question log, counters
```

Key rules, all defined in detail in `docs/05-agent-runtime.md`:

- **Prompt layout for caching.** Segment 1 is the common system prompt, byte-identical across all requests. Segment 2 is the scope block. Then the conversation. Nothing variable, such as dates or session ids, goes before segment 2. Provider-specific cache markers are passed through provider options when the configured provider needs them.
- **Language.** The agent answers in the language of the visitor's message. The widget's `lang` attribute is not sent to the agent.
- **Validation policy.** The judge applies when the scope is `project:<id>` and that project is `private`, or when the turn's tool calls touched the `files/` of any `private` project. It never applies to `summary-only` projects, which have no files.
- **Streaming policy.** In a `project:<id>` scope whose project is `private`, the whole turn is buffered from the start. In every other scope the runtime streams text deltas as they arrive and switches to buffered mode at the moment a tool call touches a private project's files; from then on, all text is held and judged. Text streamed before that moment is safe by construction: the model had not read any private file yet, the scope block never contains code, and earlier turns were validated when they were produced. In streamed mode, `progress` events may appear between deltas when the model calls tools between text chunks; the widget shows them as a transient status line and keeps the text. In buffered mode, only `progress` events are sent until the final `message`.
- **Rewrite loop.** On rejection, the rejection reason goes back to the model as an instruction to rewrite. Bounded number of attempts, then a fixed refusal message. The judge fails closed: if it errors or is unreachable, the answer is replaced by the refusal message, never sent unchecked. A refused job-offer analysis is delivered as a `message` event, not a `result`.
- **Sources.** The final event lists the files the agent read, so the widget can show where the answer came from. For private projects only file names are listed, never content.

## 9. Request flow: job offer

`POST /v1/job-offer` accepts either pasted text or a PDF upload. The service extracts text from the PDF in a separate worker process with memory and time limits, discards the file, and runs a dedicated agent flow over scope `all` whose output is a structured report: requirements extracted from the offer, evidence found in the profile and projects, a match level per requirement, gaps, and a mandatory notice that the analysis is AI-generated and must be reviewed by a human. The same validation policy applies: evidence from private projects is described, never quoted. Details: `docs/09-job-offer-analysis.md`. URL fetching is out of scope for V1.

## 10. Build and ship flow

```mermaid
flowchart LR
  A["askfolio.yaml\nPROFILE.md"] --> B["askfolio build"]
  R["git repositories\n(owner's credentials)"] --> B
  B --> C["clone at ref\nresolve commit"]
  C --> D["filter files\nstrip .git, junk, large, binary"]
  D --> E["secret scan\n(fail on findings)"]
  E --> F["generate CARD.md\n(LLM, public prompt)"]
  F --> G["index.md\nmanifest.json\nlock.json"]
  G --> H[".askfolio/snapshot/"]
  H --> I["askfolio push\n(archives of changed projects)"]
  I --> J["host: askfolio snapshot apply\nnew version, hard links, pointer swap"]
```

Rules:

- `build` is incremental per project: a project is rebuilt only when one of its inputs changed, that is the pinned commit, the tier, the filter rules or their version, the card prompt version, the card model, or the owner's card overrides. Otherwise its directory is reused from the previous snapshot. `--force` rebuilds.
- Card generation sends the filtered content of the project to the configured LLM provider, including for `private` and `summary-only` projects. This happens on the owner's machine, at build time, and the owner's privacy notice must say so.
- `summary-only` projects are cloned and read on the owner's machine to generate a richer card, then their files are dropped. Their code never leaves the owner's machine.
- Cards are generated by prompts stored in the public repository, so a visitor can inspect how they are produced. The owner reviews generated cards before pushing; `build` prints a diff of changed cards.
- `push` only transfers projects whose directory changed, plus `manifest.json`, `index.md` and `profile/`.

## 11. Trust boundaries and principles

| Boundary | What crosses it | Guarantees |
|---|---|---|
| Visitor ↔ service | Messages, scope, session token, PDF | Turnstile at session creation, origin allowlist, size limits, rate limits, daily budget. Everything from the visitor is untrusted input. |
| Service ↔ LLM provider | Prompts, tool results, answers | The provider sees snapshot content the agent reads. Choose provider and data policy accordingly. The service holds one API key, nothing else. |
| Service ↔ judge | The candidate answer and the rubric | The judge sees answers, never the snapshot. |
| Owner's machine ↔ host | Snapshot archives | One-way. The host never holds git credentials. Secrets are scanned before anything leaves the owner's machine. |
| Snapshot ↔ agent | Files through three read-only tools | No path escapes the scope view. No writes. |

Principles that every document must respect:

1. **Static first.** The portfolio never depends on the service being up.
2. **Least privilege, by construction.** The service has no shell, no code execution, no git, no write access to the snapshot, one LLM key, one judge key, one Turnstile secret.
3. **Public tier content is public.** Anything the agent can quote, a visitor can obtain. The pipeline, not the model, keeps private things out.
4. **Private tier is a calculated risk.** No code excerpts reach visitors, enforced by the validation layer. Logic and architecture can be described. The owner accepts the residual risk.
5. **Transparency.** Cards are generated by public prompts; the AI nature of the assistant is disclosed; answers cite the files they used.
6. **Cost is the first threat.** Hard ceilings exist at three levels: provider key limit, service daily budget, per-session and per-IP quotas. Defaults are generous for humans and hostile to scripts.
7. **Provider-agnostic agent, fixed judge.** The main model is any OpenAI-compatible endpoint, chosen by configuration. The judge is the OpenAI Decisions API in V1.
8. **Local first.** Everything runs with docker compose on a laptop. Fly.io is only the deployment target.

## 12. Cross-cutting conventions

- **Naming.** Product `Askfolio`. Packages `@askfolio/*`. Binary `askfolio`. Element `<askfolio-chat>`. Environment variables `ASKFOLIO_*`. Project ids match the scope grammar. Code, comments, docs and identifiers in English.
- **Configuration.** Environment variables only, validated at startup with a Zod schema in `packages/shared`; the service refuses to start on an invalid configuration. `docs/10-configuration-reference.md` is the single owner of variable names and defaults: every other document uses its names and never introduces a variable that is not listed there. Core variables every document may assume: `ASKFOLIO_DATA_DIR` (default `/data`), `ASKFOLIO_PORT` (default 8787), `ASKFOLIO_LLM_BASE_URL`, `ASKFOLIO_LLM_API_KEY`, `ASKFOLIO_LLM_MODEL`, `ASKFOLIO_JUDGE_API_KEY`, `ASKFOLIO_TURNSTILE_SECRET`, `ASKFOLIO_TURNSTILE_SITE_KEY`, `ASKFOLIO_SESSION_SECRET`, `ASKFOLIO_ALLOWED_ORIGINS`, `ASKFOLIO_DAILY_BUDGET_USD`, `ASKFOLIO_SNAPSHOT_KEEP_VERSIONS`.
- **Session token.** Opaque string `af1.<base64url payload>.<base64url HMAC-SHA256>`, signed with `ASKFOLIO_SESSION_SECRET`, carrying a session id, issue and expiry times. Defined once in `docs/03-api-contract.md`; other documents refer to it, never redefine it.
- **Errors.** JSON body `{ "error": { "code": "<snake_case>", "message": "<human readable>" } }`. Codes are an enum in `packages/shared`. The ones every document may assume: `invalid_request`, `invalid_scope`, `turnstile_failed`, `unauthorized`, `origin_not_allowed`, `not_found`, `conversation_limit`, `rate_limited`, `budget_exhausted`, `payload_too_large`, `unsupported_media_type`, `document_unreadable`, `service_unavailable`, `internal_error`.
- **SSE.** Event names: `progress`, `delta`, `message`, `sources`, `result`, `error`, `done`. Headers are sent immediately; a comment keepalive is emitted every 15 seconds. Client IP is read from the platform header (`Fly-Client-IP`) when present.
- **Versioning.** Snapshot `formatVersion`, system prompt version, card prompt version and judge rubric version are explicit integers or strings recorded in `manifest.json`, `meta.json` and the question log. The API is under `/v1`.
- **Time.** UTC everywhere. The daily budget resets at 00:00 UTC.
- **Privacy.** PDFs are never stored. Job-offer text is never stored. IPs are hashed with a daily salt before storage. Question log retention is configurable, default 30 days.
- **Limits are configuration.** Every ceiling has a default in `packages/shared` and an environment override. When a limit is hit, the API returns a specific error code and the widget shows a polite message with the contact link.

## 13. What each document must define

| Document | Owns |
|---|---|
| `01-vision.md` | Problem, goals, non-goals, principles in prose, who it is for. |
| `03-api-contract.md` | Every endpoint, request and response schemas, SSE event payloads, error codes, limits behaviour, CORS, examples. |
| `04-snapshot-and-manifest.md` | `askfolio.yaml` schema, `manifest.json` and `meta.json` schemas, `lock.json`, filter rules, secret scanning, card and index generation, tiers semantics, snapshot store and `apply` algorithm. |
| `05-agent-runtime.md` | Prompt assembly, caching, tool implementations and bounds, tool loop limits, validation layer, judge rubric, rewrite loop, streaming vs buffering, sources, SQLite schema, cost accounting. |
| `06-security-and-abuse.md` | Threat model, Turnstile, sessions, rate limits, daily budget, origin allowlist, PDF handling, prompt injection posture, container hardening, logging and privacy, disclosures. |
| `07-maintainer-cli.md` | Every command, flags, workflows for first setup, adding a project, updating, removing, pushing, rollback, evaluation. |
| `08-widget.md` | Element API, attributes, events, states, i18n, rendering and sanitisation, degradation, accessibility, integration recipe. |
| `09-job-offer-analysis.md` | Inputs, PDF extraction, the analysis flow, the report schema, disclaimers, limits. |
| `10-configuration-reference.md` | Every `ASKFOLIO_*` variable with type, default, description, and which component reads it. |
| `11-roadmap.md` | V1 scope as a checklist, backlog, explicitly rejected ideas. |
| `decisions/` | One ADR per decision, D1 to D18, with context, decision, consequences. |
| `AGENTS.md` | How to work in this repository: tooling, conventions, what never to do, where to look first. |
