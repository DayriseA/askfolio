# 02 — Architecture

This is the anchor document. It fixes the vocabulary, the component boundaries, the names of the moving parts and the contracts that every other document reuses. When another document and this one disagree, this one wins and the other one must be fixed.

Decisions behind this design are recorded in `docs/decisions/`.

## 1. What Askfolio is

Askfolio is a self-hostable AI agent for personal portfolio websites. A visitor of the portfolio, typically a recruiter, chats with the agent about the owner: their profile and career, each showcased project, and the fit between the owner and a job offer the visitor pastes or uploads.

Three properties shape everything:

1. **The portfolio stays a plain static site.** Askfolio is a separate service plus an embeddable widget, or a headless client for a site that builds its own chat interface (D13). If the service is down, the portfolio works and the widget, or the site's own interface, hides itself or shows an "unavailable" state.
2. **The agent explores a read-only snapshot.** It has three tools, list, search and read, over a snapshot of the owner's content that was built on the owner's machine and shipped to the host inside the service image. The running service never holds git credentials, never writes to the snapshot, and never executes code.
3. **Calculated risk, by tiers.** Each project is `public`, `private` or `summary-only`. Private projects can be explored by the agent, which answers questions about them clearly, but no source code that can be copied, raw or disguised, reaches the visitor, enforced by a deterministic pre-check and a judge model before the answer is sent: rebuilding the program through questions is made laborious, not impossible (D8). Summary-only projects exist at runtime only as a generated card, with no code on the host at all.

## 2. Glossary

| Term | Meaning | French term |
|---|---|---|
| **Owner** | The person whose portfolio it is. Also the maintainer of their Askfolio deployment. | propriétaire, mainteneur |
| **Visitor** | Anonymous user of the portfolio who talks to the agent. | visiteur, recruteur |
| **Integrator** | Whoever embeds the widget in a site, or builds the site's own chat interface on the headless client. Usually the owner. | intégrateur |
| **Service** | The HTTP server (`packages/service`). Runs the API, the agent runtime and the validation layer, and keeps its state through the state store. | service, harnais |
| **Agent runtime** | The loop inside the service that calls the LLM with tools until it produces an answer. Built on the Vercel AI SDK with explicit provider instances, `@ai-sdk/openai-compatible` and, when configured, `@ai-sdk/anthropic`, in the order of `ASKFOLIO_LLM_PROVIDERS` (D3); a bare model string is never used, because it would route through the Vercel AI Gateway. | boucle d'agent, runner |
| **Widget** | The `<askfolio-chat>` web component (`packages/widget`) embedded in the portfolio. | widget |
| **Headless client** | A client of the API with no visuals (`packages/widget`, a second build output), for an integrator who builds their own chat interface (D13). | client sans interface |
| **CLI** | The `askfolio` command (`packages/cli`) the owner runs on their own machine to build and ship the snapshot and to export the question log. Nothing of it runs on the host. | commande du mainteneur |
| **Snapshot** | The read-only directory tree the agent explores: profile, project cards, project files, index, manifest. Built by the CLI, shipped inside the owner image. | snapshot |
| **Generic image** | The open-source Askfolio service image, built from this repository. Contains no owner content. | image générique |
| **Owner image** | An image built by the CLI on the owner's machine `FROM` the generic image, with the owner's snapshot copied in read-only. Pushed only to the private registry of the owner's deployment. | image du propriétaire |
| **State store** | Where the service keeps everything that outlives a request (sessions, conversations, counters, spend, salts, question log), behind the `StateStore` interface: Convex in production, memory in degraded mode and in tests. | stockage d'état |
| **Degraded mode** | The service answering with its in-memory state store, under a reduced daily budget, while the remote state store is unreachable. | mode dégradé |
| **Manifest (config)** | `askfolio.yaml`, the owner's declaration of profile and projects. Lives on the owner's machine. | manifeste |
| **Manifest (resolved)** | `manifest.json` inside a snapshot: the resolved form, with pinned commits and build metadata. | manifeste résolu |
| **Project** | One showcased piece of work, usually one git repository. Identified by a `project id`. | projet, repo |
| **Tier** | `public`, `private` or `summary-only`. Governs what the agent can read and what the visitor can receive. | niveau |
| **Card** | `CARD.md`, a markdown summary of one project, written on the owner's machine by a local agent the owner runs, following a public prompt, from the project's files and the owner's own context (overrides and notes), then checked and rendered by the CLI. One section is the owner's word and says so; the others come from the files (D6). | fiche |
| **Profile** | `PROFILE.md`, written by the owner. Career, CV, how they work. | fiche profil, CV |
| **Index** | `index.md`, generated list of all projects with one line each, used when the scope is `all`. | index |
| **Scope** | What a conversation is about: `profile`, `project:<id>` or `all`. Sent by the widget with every request, validated by the service. | scope, périmètre |
| **Scope view** | The virtual, read-only file tree the agent sees for a given scope. | racines autorisées |
| **Judge** | A decision model that checks an answer before it is sent to the visitor: the OpenAI Decisions API. | juge |
| **Validation layer** | The step between the agent's final answer and the visitor: deterministic pre-check, judge, rewrite loop. | couche de validation |
| **Session** | An anonymous, signed, short-lived token obtained after a Turnstile check. Required for chat and job-offer requests. | session |
| **Daily budget** | A configured spend ceiling per UTC day. When reached, the service refuses new agent work until the next day. | budget journalier, coupe-circuit |
| **Visitor's ceiling** | A configured spend ceiling per visitor (the IP hash of the UTC day) and per UTC day (D9). When a visitor's spend reaches it, the service refuses that visitor until the next day, and serves the others. | plafond par visiteur |
| **Question log** | Anonymous record of questions asked, for the owner. | journal anonyme des questions |

## 3. Components

```mermaid
flowchart LR
  subgraph Browser["Visitor's browser"]
    P[Static portfolio page]
    W["&lt;askfolio-chat&gt; widget"]
    P -- "open({scope, draft})" --> W
  end

  subgraph Host["Host (Fly.io machine, one stateless container)"]
    API[HTTP API]
    RT[Agent runtime]
    VAL[Validation layer]
    SS[(Snapshot, read-only in the image)]
    API --> RT --> VAL --> API
    RT -- list/search/read --> SS
  end

  subgraph External["External services"]
    LLM["LLM provider(s)\n(OpenAI-compatible API, OpenRouter by default;\nAnthropic Messages API by configuration)"]
    JUDGE["Judge\n(OpenAI Decisions API)"]
    TS["Cloudflare Turnstile"]
    CX[("State store\n(Convex, EU)")]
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
  API -- "StateStore calls, secret-gated" --> CX
  CLI -. "eval, fallback grader (--grader api)" .-> LLM
  CLI -- "owner image, fly deploy" --> SS
  CLI -- "deploy functions, log export" --> CX
```

### 3.1 Widget (`packages/widget`)

- A single custom element, `<askfolio-chat>`, delivered as one ES module script. Shadow DOM for style isolation.
- Distribution: the integrator copies a pinned `askfolio-chat.js` into their own static site and serves it from there. The file comes from the GitHub release of a version, from `v0.2.0` on, or from a build of the repository at a commit that has no release (D14, `docs/08-widget.md` section 1). There is no npm package. The service never serves the widget, so the widget can render its unavailable state when the service is down.
- Attributes: `service-url`, `scope` (default scope, default `all`), `lang` (`fr` or `en`, UI chrome only), `contact-url` (shown when limits are reached or the service is off), `privacy-url`, `no-launcher` (no floating button; the site opens the widget through the API), `hide-when-unavailable`.
- JavaScript API: `open({ scope?, draft?, view? })` opens the panel with an optional scope override, a pre-filled draft the visitor must confirm, or the job-offer view. `close()`. A read-only `state` property. Nothing is ever sent without the visitor's action.
- DOM events: `askfolio:open`, `askfolio:close`, `askfolio:statechange`, `askfolio:message`, `askfolio:error`. Event payloads never contain message text.
- On load, it calls `GET /v1/health`, which also provides the Turnstile site key. If unreachable or the budget is exhausted, it renders a disabled state with the contact link, or hides itself when `hide-when-unavailable` is set.
- Renders markdown from the agent with a sanitizer: no raw HTML, no images, links restricted to `http(s)`.
- Shows an "AI assistant" disclosure permanently.
- Talks only to the service. It never holds API keys.

Details: `docs/08-widget.md`.

**Headless client (D13).** For an integrator who builds their own chat interface, `packages/widget` also builds a client with no visuals: a second build output, free of zod and with no custom element, distributed like the widget and served from the integrator's own site. It holds the transport the widget itself rests on (health, Turnstile, session, the SSE stream, the upload), a small class that keeps the session token, the limits and the conversation id and resends once on `401` and on `404 not_found`, and a separate Markdown entry with the widget's allowlist. It keeps its session in `sessionStorage`, with memory as the fallback, so a page load in the same tab continues it; the widget keeps its token in memory. It exports the official disclosure text and reports the service's state. What the widget does on screen belongs to the integrator's interface: the disclosure shown permanently, safe rendering of answers, the unavailable state, accessibility. Details: `docs/14-headless-client.md`.

### 3.2 Service (`packages/service`)

One Node.js process, one container. Four internal parts:

- **HTTP API.** Sessions, chat, job-offer, health. Listens on `ASKFOLIO_PORT` (default 8787). CORS restricted to an allowlist of exact origins. Streams with Server-Sent Events. Conversations are stored server-side, bounded, keyed by a `conversationId` that belongs to one session and one scope; the client sends only the new message. `GET /v1/health` is public and returns the service version, the loaded snapshot version and `formatVersion`, the budget state (never amounts), the state store state (`ok` or `degraded`) and the Turnstile site key. Contract: `docs/03-api-contract.md`.
- **Agent runtime.** Builds the prompt for the scope, runs the tool loop with the LLM, collects which files were read. Built on the Vercel AI SDK with one or two providers, OpenAI-compatible and Anthropic, and an ordered failover between them (D3). Details: `docs/05-agent-runtime.md`.
- **Validation layer.** Decides whether an answer must be checked, runs the deterministic pre-check and the judge, drives the rewrite loop, and decides between streaming and buffering. Details: `docs/05-agent-runtime.md` and `docs/06-security-and-abuse.md`.
- **State store client.** Everything that outlives a request goes through the `StateStore` interface (defined in `@askfolio/shared`, implemented in `@askfolio/state`): daily IP salts, sessions, conversations, rate counters, spend ledger and daily spend, question log. Production uses `ConvexStateStore` (section 3.5); the check-and-increment before an LLM call and the end-of-turn writes are each one atomic Convex mutation. When Convex is unreachable, the service switches to `MemoryStateStore` in degraded mode, under a reduced daily budget, and reports it in `GET /v1/health`. Details: `docs/05-agent-runtime.md` section 8.

The service keeps nothing on local disk. It loads the snapshot once at startup from the read-only directory `ASKFOLIO_SNAPSHOT_DIR` (default `/snapshot`) baked into the owner image; a new snapshot means a new image and a restart (section 5.3).

### 3.3 CLI (`packages/cli`)

Runs on the owner's machine with the owner's normal git credentials. Commands: `init`, `project add|update|remove`, `card prepare|check` (the inputs a local agent writes each card from, and the checks of that card, D6), `build`, `push`, `eval`, `log export` (reads the question log from the state store with owner-side credentials; there is no service API endpoint for it). `push --target fly` deploys the Convex functions, builds the owner image locally and deploys it with `fly deploy`. Details: `docs/07-maintainer-cli.md`.

The build never runs on the host. The host never sees a git token, and the service image never contains the CLI. `askfolio guide` prints the operator guide, `docs/12-operator-guide.md`, for an owner or an agent who operates Askfolio rather than changing its code. The `eval` command ships with a built-in case set in `packages/cli/eval/cases.yaml`; `--cases` overrides it. A run is graded by a local agent the owner runs, from the grading directory `eval` writes, and `eval score` completes it; the API grader is the fallback (D10).

### 3.4 Shared (`packages/shared`)

Types, Zod schemas and constants used by the others: scope grammar, manifest schemas, API request and response schemas, SSE event schemas, config schema, limits defaults, and the `StateStore` interface with the Zod schemas of the records it exchanges (a contract between `service` and `state`, D15). Any contract that two packages share is defined here once. What `@askfolio/state` imports from it also runs inside Convex, so that part stays free of Node built-ins. Shared code that needs Node built-ins (file hashing, the safe directory walk) is exported separately as `@askfolio/shared/node`, which only `service` and `cli` import.

### 3.5 State (`packages/state`)

The two implementations of the `StateStore` interface of `@askfolio/shared` (`ConvexStateStore`, `MemoryStateStore`), a conformance test suite run against both, and the Convex backend in `packages/state/convex/`: schema, functions, scheduled retention (`crons.ts`) and the committed `_generated` code. Every Convex function callable from outside checks the shared secret `ASKFOLIO_STATE_SECRET` or is internal; none is callable anonymously. Code under `convex/` runs inside Convex and reads Convex environment variables, never the service configuration. Details: `docs/05-agent-runtime.md` section 8 and `docs/06-security-and-abuse.md` section 7.1.

### 3.6 External dependencies

| Dependency | Role | Replaceable? |
|---|---|---|
| LLM provider: an OpenAI-compatible API, and Anthropic's Messages API (D3) | The main agent model, one or two providers in the configured order, the second the fallback; in the CLI, only the fallback grader of `askfolio eval` (`--grader api`): a run is graded by the owner's local agent by default (D10), and no card is written through it (D6). Default: OpenRouter with `deepseek/deepseek-v4.1-flash-1017`, one provider. | Yes, by configuration only. Any OpenAI-compatible endpoint, Anthropic, or both in either order. |
| OpenAI Decisions API | The judge. | No: fixed by D8. A generic judge is not planned (`docs/11-scope.md` section 2). |
| Cloudflare Turnstile | Bot check at session creation. Test keys exist for development. | No. |
| Convex | The state store: one deployment in the EU region `aws-eu-west-1` (Dublin), functions deployed from the installed `packages/state` by `askfolio push --target fly`, which runs the Convex CLI's `convex deploy` with code generation disabled. | Behind the `StateStore` interface; a Postgres implementation is not planned (`docs/11-scope.md` section 2). Degraded mode keeps the service answering without it. |
| Fly.io | Hosting. One stateless machine without a volume, suspend when idle. | The service is a plain container; only the image deploy step of `push --target fly` is Fly-specific. |

## 4. Repository layout

```
askfolio/
  AGENTS.md                      the contributor guide, for AI coding agents and human developers alike
  CLAUDE.md                      two-line pointer to AGENTS.md
  README.md
  CHANGELOG.md                   what each version changes for integrators and operators (D14)
  .github/workflows/checks.yml   the checks and the generic image build, on pull requests and pushes to dev and main
  .github/workflows/release.yml  builds and publishes a release when its tag is pushed (D14)
  package.json                   pnpm workspace root
  packages/
    shared/                      @askfolio/shared   types, schemas, constants
    service/                     @askfolio/service  the HTTP service
      prompts/                   system prompt and judge rubric, versioned text files
    cli/                         @askfolio/cli      the askfolio command
      prompts/                   card prompts and the eval grader's prompts, versioned, public
      eval/cases.yaml            built-in evaluation and attack cases
    widget/                      @askfolio/widget   <askfolio-chat>, and the headless client (D13)
    state/                       @askfolio/state    StateStore implementations, conformance suite, Convex backend
      convex/                    Convex schema, functions, crons.ts, committed _generated/
  examples/
    portfolio-demo/              static page that embeds the widget, used in dev; headless/ is the reference
                                 example of docs/14
    askfolio.example.yaml        example manifest
  deploy/
    Dockerfile                   generic service image; includes ripgrep, no owner content, no CLI
    Dockerfile.dockerignore      build-context allowlist of the generic image
    docker-compose.yml           local development
    fly.toml.example             reference Fly configuration
    .env.example                 template of the local stack's .env
    .env.owner.example           template of .env.owner, the identifiers of a Fly.io and Convex deployment
    OWNER-ENVIRONMENT.md         operating a Fly.io and Convex deployment from a checkout
    dev/                         development container (Dockerfile, compose.yml)
  docs/
    01-vision.md … 14-headless-client.md
    decisions/                   one short ADR per decision, and their index
  scripts/                       the development container's launcher, checks, development helpers
  working_docs/                  temporary work material, empty between pieces of work
```

Tooling (`AGENTS.md`): pnpm workspaces, TypeScript strict, Node 26, Vitest, Biome for lint and format, `convex-test` for the Convex functions.

## 5. Content model

### 5.1 On the owner's machine

```
<workspace>/
  askfolio.yaml                  the manifest (config): profile path, projects, tiers, sources, refs
  profile/
    PROFILE.md                   written by the owner
  notes/
    <id>.md                      optional owner notes of a project's card (card.notes), approved by the owner; reach the snapshot only through the card
  .askfolio/
    cache/                       git clones, reused between builds
    cards/                       per project, the filtered copy and inputs a local agent writes its card from; never in the snapshot
    snapshot/                    the last built snapshot (same layout as in the owner image)
    outgoing/                    per push: snapshot.tar and the generated owner Dockerfile
    lock.json                    pinned commit per project, card prompt version used
```

### 5.2 Snapshot layout (identical on the owner's machine and in the owner image)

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

- `formatVersion` is an integer. The service refuses to load a snapshot whose `formatVersion` it does not support; it then runs without a snapshot and reports `snapshot: null` in health.
- A project directory is immutable once built. Updating a project replaces its directory; untouched projects are reused as they are by the next build.
- No symlinks, no `.git`, no files above a configured size, no secrets (the build fails if the scanner finds any), no binaries, no lockfiles, no dependency directories. The full filter list is in `docs/04-snapshot-and-manifest.md`.
- Everything under `projects/<id>/files/` of a `public` project may be quoted to a visitor. Everything under a `private` project's `files/` may be read by the agent but never quoted. A `summary-only` project has no `files/`.

### 5.3 Snapshot in the service image

```
generic image (deploy/Dockerfile)     the service and ripgrep; no owner content, no CLI
owner image = FROM generic image
  /snapshot/                          ASKFOLIO_SNAPSHOT_DIR: the snapshot of section 5.2,
                                      root-owned, files 0444, directories 0555
```

`askfolio push` validates the local snapshot, packages it as a reproducible `snapshot.tar` and builds the owner image from a generated Dockerfile (`FROM` the generic image, then the archive added at `/snapshot/`). The Fly target builds it with the local Docker daemon and deploys it with `fly deploy --local-only`, which pushes it only to the app's private registry; an owner image is never pushed to a public registry. Image layout and packaging: `docs/04-snapshot-and-manifest.md` section 9.

The service loads the snapshot once at startup and serves that version until the process ends: a new snapshot is a new image and a restart, and rollback is redeploying the previous owner image. The snapshot version reported in health and recorded in the question log is the manifest's `builtAt` written as `YYYYMMDDTHHMMSSZ`.

A snapshot that contains `private` projects is refused at startup when `ASKFOLIO_JUDGE_API_KEY` is not configured: the service logs the error and exits, so the deployment does not come up and `push` reports it. The judge is mandatory as soon as one private project exists.

In development, `askfolio push --target local:<dir>` writes the snapshot into a directory that docker compose mounts read-only at `/snapshot` in the generic image; restarting the service loads it. The only Fly-specific code path is the image deploy step of `push --target fly`.

## 6. Scope and scope views

Scope grammar, defined once in `packages/shared`:

```
scope       = "profile" | "all" | "project:" project-id
project-id  = /^[a-z0-9][a-z0-9-]{0,63}$/
```

The service validates the scope against the loaded `manifest.json`. An unknown project id is a `400 invalid_scope`.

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
  participant S as State store (Convex)

  V->>A: POST /v1/sessions (Turnstile token)
  A->>S: create session, check and count IP sessions (one mutation)
  A-->>V: session token

  V->>A: POST /v1/chat (token, scope, conversation, message)
  A->>S: admit turn: session, conversation, quotas, daily budget, visitor's ceiling (one mutation)
  A->>R: run(scope, conversation)
  R->>R: build prompt = common system block + scope block + conversation
  loop tool loop, bounded by max steps
    R->>L: chat completion with tools
    L-->>R: tool call or final answer
    R->>R: execute tool over the scope view, record touched projects
  end
  alt judge does not apply
    R-->>A: stream answer deltas
    A-->>V: SSE delta… message, sources
  else judge applies (private project touched)
    A-->>V: SSE progress events only
    R->>R: deterministic pre-check
    R->>J: predicate: contains code or disguised code?
    alt rejected
      R->>L: rewrite with the rejection reason (bounded retries)
    end
    alt verdict reached
      R-->>A: final answer or canned refusal
      A-->>V: SSE message, sources
    else validation cannot conclude (judge or rewrite call failed)
      R-->>A: failure
      A-->>V: SSE error service_unavailable
    end
  end
  A->>S: finish turn: messages, spend ledger and daily spend, question log (one mutation)
  A-->>V: SSE done
```

On the normal path the end-of-turn mutation runs before `done`: a `done` whose status is `ok` or `refused` follows a recorded turn, saved to the conversation when it carries `conversationId`. A `done` whose status is `error` makes no such promise: the turn failed, the end-of-turn write failed after an answer was delivered (the stream then sends `error` `internal_error` first), or the stream reached its time bound and was closed before that write completed. When the end-of-turn mutation fails, the service tries to record the turn's ledger rows alone (`AGENTS.md` rule 12); if that fails too, the loss is logged (`turn_spend_lost`). The end-of-turn write of a failed turn records its spend and its question-log row but saves no message.

Key rules, all defined in detail in `docs/05-agent-runtime.md`:

- **Prompt layout for caching.** Segment 1 is the common system prompt, byte-identical across all requests. Segment 2 is the scope block. Then the conversation. Nothing variable, such as dates or session ids, goes before segment 2. Provider-specific cache markers are passed through provider options when the configured provider needs them.
- **Language.** The agent answers in the language of the visitor's message. The widget's `lang` attribute is not sent to the agent.
- **Validation policy.** The judge applies when the scope is `project:<id>` and that project is `private`, or when the turn's tool calls touched the `files/` of any `private` project. It never applies to `summary-only` projects, which have no files.
- **Streaming policy.** In a `project:<id>` scope whose project is `private`, the whole turn is buffered from the start. In every other scope the runtime streams text deltas as they arrive and switches to buffered mode at the moment a tool call touches a private project's files; from then on, all text is held and judged. Text streamed before that moment is safe by construction: the model had not read any private file yet, the scope block never contains code, and earlier turns were validated when they were produced. In streamed mode, `progress` events may appear between deltas when the model calls tools between text chunks; the widget shows them as a transient status line and keeps the text. In buffered mode, only `progress` events are sent until the final `message`.
- **Rewrite loop.** On rejection, the rejection reason goes back to the model as an instruction to rewrite. Bounded number of attempts, then a fixed refusal message, which is delivered only when the rewrites are exhausted and the last candidate was still rejected. The judge fails closed: an answer is never sent unchecked. When no verdict can be reached (the judge errors or is unreachable after its retry, or the model call of a rewrite fails), the turn ends as a failed turn, with the error `service_unavailable` and nothing delivered or saved, so that the visitor can ask again (D8). In a round where one judge call fails and another rejects, the rejection wins and the candidate is rewritten. A refused job-offer analysis is delivered as a `message` event, not a `result`.
- **Sources.** The `sources` event lists the files the agent read, so the widget can show where the answer came from. For private projects only file names are listed, never content.

## 9. Request flow: job offer

`POST /v1/job-offer` accepts either pasted text or a PDF upload. The service extracts text from the PDF in a separate worker process with memory and time limits, discards the file, and runs a dedicated agent flow over scope `all` whose output is a structured report: requirements extracted from the offer, evidence found in the profile and projects, a match level per requirement, gaps, and a mandatory notice that the analysis is AI-generated and must be reviewed by a human. The same validation policy applies: evidence from private projects is described, never quoted. Details: `docs/09-job-offer-analysis.md`. URL fetching is not supported (D11).

## 10. Build and ship flow

```mermaid
flowchart LR
  A["askfolio.yaml\nPROFILE.md"] --> P["askfolio card prepare\nfiltered, scanned copy and inputs\nin .askfolio/cards/<id>/"]
  R["git repositories\n(owner's credentials)"] --> P
  P --> Q["local agent writes card.json\n(public prompt)"]
  Q --> B["askfolio build"]
  A --> B
  R --> B
  B --> C["clone at ref\nresolve commit"]
  C --> D["filter files\nstrip .git, junk, large, binary"]
  D --> E["secret scan\n(fail on findings)"]
  E --> F["card.json checked\nCARD.md rendered by the CLI"]
  F --> G["index.md\nmanifest.json\nlock.json"]
  G --> H[".askfolio/snapshot/"]
  H --> I["askfolio push\nvalidate, snapshot.tar"]
  I --> K["convex deploy, codegen disabled\n(state functions, deploy key)"]
  K --> J["fly deploy --local-only\nowner image FROM generic image"]
  J --> L["service restarts\nloads /snapshot at startup"]
```

Rules:

- `build` is incremental per project: a project is rebuilt only when one of its inputs changed, that is the pinned commit, the tier, the filter rules or their version, the card prompt version, or the owner's card overrides and notes. Otherwise its directory is reused from the previous snapshot. `--force` rebuilds.
- A card is written by a local agent the owner runs on the filtered copy that `askfolio card prepare` places under `.askfolio/cards/<id>/` (D6); `build` takes it from there and makes no model call. The agent writes the card JSON, which the CLI checks (schema, no code, verifiable links and numbers, secret and personal-data scan, a size guardrail on the rendered card that the owner may raise) and renders with one layout. The filtered content of the project, including for `private` and `summary-only` projects, reaches the model provider of the owner's agent from the owner's machine, and the owner's privacy notice must say so.
- `summary-only` projects are cloned and read on the owner's machine to write a richer card, then their files are dropped from the build. Their files never enter the snapshot, the owner image, the host or the state store; they reach only the local agent that writes the card, and a prepared copy may stay under `.askfolio/` on the owner's machine.
- What a repository cannot show, the owner states: the card overrides and a notes file of the workspace, drafted by the operating agent from what the owner says and gives and approved by the owner, reach the writing agent as authoritative inputs, apart from the project's files (D6). The notes are scanned like the profile. One section of the card, the owner's, holds what they state and says so; every other section comes from the files. Material the owner gives never enters the snapshot; what the notes hold becomes public through the card, for every tier, and the owner's review is the control. An independent review of each card precedes the owner's.
- Cards follow prompts stored in the public repository, so a visitor can inspect how they are produced, and the provenance line of each card, its third line, under the title, names its writer and the prompt version. The owner reviews cards before pushing; `build` prints a diff of changed cards.
- `push` ships the whole validated snapshot in one image layer; only the build is incremental. For the Fly target it first deploys the Convex functions, with the Convex CLI of the installed `@askfolio/state` package and code generation disabled (the committed `_generated` code is used as it is), which are kept compatible with the image currently running unless a change states otherwise (D15), then deploys the owner image. Details: `docs/07-maintainer-cli.md` section 2.6.

## 11. Trust boundaries and principles

| Boundary | What crosses it | Guarantees |
|---|---|---|
| Visitor ↔ service | Messages, scope, session token, PDF | Turnstile at session creation, origin allowlist, size limits, rate limits, the visitor's ceiling, daily budget. Everything from the visitor is untrusted input. |
| Service ↔ LLM provider | Prompts, tool results, answers | The provider sees snapshot content the agent reads. Choose provider and data policy accordingly. The service holds one API key per configured provider, nothing else. |
| Service ↔ state store | Session and conversation records, visitor messages and delivered answers, counters, spend, question log, IP hashes | Every call carries the shared secret; no Convex function is callable anonymously. Raw IPs never cross: they are hashed with the daily salt first. The state store never sees the snapshot. |
| Service ↔ judge | The candidate answer and the rubric | The judge sees answers, never the snapshot. |
| Owner's machine ↔ host | The owner image, through the deployment's private registry | One-way. The host never holds git credentials, a Fly token or the Convex deploy key. Secrets are scanned before anything leaves the owner's machine. |
| Snapshot ↔ agent | Files through three read-only tools | No path escapes the scope view. No writes. |

Principles that every document must respect:

1. **Static first.** The portfolio never depends on the service being up.
2. **Least privilege, by construction.** The service has no shell, no code execution, no git, no write access to the snapshot, one LLM key per configured provider (at most two), one judge key, one Turnstile secret, one state store secret.
3. **Public tier content is public.** Anything the agent can quote, a visitor can obtain. The pipeline, not the model, keeps private things out.
4. **Private tier is a calculated risk.** No code that can be copied, raw or disguised, reaches visitors, enforced by the validation layer. Logic, architecture and technical vocabulary can be described (D8). The owner accepts the residual risk. A project that needs stronger protection is `summary-only`: its files never enter a snapshot, so they are never deployed and never reach the host or the state store.
5. **Transparency.** Cards are written following public prompts; the AI nature of the assistant is disclosed; answers cite the files they used.
6. **Cost is the first threat.** Hard ceilings exist at four levels: the provider's limit outside the code (a key's daily limit, or Anthropic's included credits, D3), service daily budget, the spend ceiling per visitor (D9), per-session and per-IP quotas. Defaults are generous for humans and hostile to scripts.
7. **Provider-agnostic agent, fixed judge.** The main model is any OpenAI-compatible endpoint or Anthropic's Messages API, one or two in an order chosen by configuration (D3). The judge is the OpenAI Decisions API.
8. **Local first.** Everything runs with docker compose on a laptop, the state store included (in memory in development). Fly.io is only the deployment target: the only Fly-specific code path is the image deploy step of `askfolio push --target fly`.

## 12. Cross-cutting conventions

- **Naming.** Product `Askfolio`. Packages `@askfolio/*`. Binary `askfolio`. Element `<askfolio-chat>`. Environment variables `ASKFOLIO_*`. Project ids match the scope grammar. Code, comments, docs and identifiers in English.
- **Configuration.** Environment variables only, validated at startup with a Zod schema in `packages/shared`; the service refuses to start on an invalid configuration. `docs/10-configuration-reference.md` is the single owner of variable names and defaults: every other document uses its names and never introduces a variable that is not listed there. Core variables every document may assume: `ASKFOLIO_SNAPSHOT_DIR` (default `/snapshot`), `ASKFOLIO_STATE_URL`, `ASKFOLIO_STATE_SECRET`, `ASKFOLIO_PORT` (default 8787), `ASKFOLIO_LLM_BASE_URL`, `ASKFOLIO_LLM_API_KEY`, `ASKFOLIO_LLM_MODEL`, `ASKFOLIO_JUDGE_API_KEY`, `ASKFOLIO_TURNSTILE_SECRET`, `ASKFOLIO_TURNSTILE_SITE_KEY`, `ASKFOLIO_SESSION_SECRET`, `ASKFOLIO_ALLOWED_ORIGINS`, `ASKFOLIO_DAILY_BUDGET_USD`. Code running inside Convex reads only Convex environment variables (`docs/10-configuration-reference.md` section 4).
- **Session token.** Opaque string `af1.<base64url payload>.<base64url HMAC-SHA256>`, signed with `ASKFOLIO_SESSION_SECRET`, carrying a session id, issue and expiry times. Defined once in `docs/03-api-contract.md`; other documents refer to it, never redefine it.
- **Errors.** JSON body `{ "error": { "code": "<snake_case>", "message": "<human readable>" } }`. Codes are an enum in `packages/shared`. The ones every document may assume: `invalid_request`, `invalid_scope`, `turnstile_failed`, `unauthorized`, `origin_not_allowed`, `not_found`, `conversation_limit`, `rate_limited`, `budget_exhausted`, `payload_too_large`, `unsupported_media_type`, `document_unreadable`, `service_unavailable`, `internal_error`.
- **SSE.** Event names: `progress`, `delta`, `message`, `sources`, `result`, `error`, `done`. Headers are sent immediately; a comment keepalive is emitted every 15 seconds. Client IP is read from the platform header (`Fly-Client-IP`) when present.
- **Versioning.** Snapshot `formatVersion`, system prompt version, card prompt version and judge rubric version are explicit integers or strings recorded in `manifest.json`, `meta.json` and the question log. The API is under `/v1`.
- **Time.** UTC everywhere. The daily budget resets at 00:00 UTC.
- **Privacy.** PDFs are never stored. Job-offer text is never stored. IPs are hashed with a daily salt before storage and before reaching the state store. The raw address leaves the service in one place only: Cloudflare Turnstile's verification at session creation (`remoteip`, `docs/03-api-contract.md` section 4.3). Question log retention is configurable, default 30 days, and runs in the state store even while the machine sleeps.
- **Limits are configuration.** Every ceiling has a default in `packages/shared` and an environment override. When a limit is hit, the API returns a specific error code and the widget shows a polite message with the contact link.

## 13. What each document must define

| Document | Owns |
|---|---|
| `01-vision.md` | Problem, goals, non-goals, principles in prose, who it is for. |
| `03-api-contract.md` | Every endpoint, request and response schemas, SSE event payloads, error codes, limits behaviour, CORS, examples. |
| `04-snapshot-and-manifest.md` | `askfolio.yaml` schema, `manifest.json` and `meta.json` schemas, `lock.json`, filter rules, secret scanning, card and index generation, tiers semantics, owner image layout and snapshot packaging. |
| `05-agent-runtime.md` | Prompt assembly, caching, tool implementations and bounds, tool loop limits, validation layer, judge rubric, rewrite loop, streaming vs buffering, sources, the state store (`StateStore` operations, Convex tables and functions, atomic mutations, retention crons, degraded mode), cost accounting, snapshot loading. |
| `06-security-and-abuse.md` | Threat model, Turnstile, sessions, rate limits, daily budget and degraded-mode ceilings, origin allowlist, PDF handling, prompt injection posture, container hardening, security of the Convex functions, logging and privacy, disclosures. |
| `07-maintainer-cli.md` | Every command, flags, workflows for first setup (Fly app, machine placement, Convex deployment), adding a project, updating, removing, pushing (Convex deploy order, owner image, `fly deploy`), rollback, region-outage runbook, evaluation, question log export. |
| `08-widget.md` | Element API, attributes, events, states, i18n, rendering and sanitisation, degradation, accessibility, integration recipe. |
| `09-job-offer-analysis.md` | Inputs, PDF extraction, the analysis flow, the report schema, disclaimers, limits. |
| `10-configuration-reference.md` | Every `ASKFOLIO_*` variable with type, default, description, and which component reads it. |
| `11-scope.md` | What the product covers today, what is not planned, and the approaches that were rejected. |
| `12-operator-guide.md` | Operating Askfolio for an owner (D6): the path from projects and tiers to cards written by a local agent, build, local push, evaluation and deployment, the commands with their `--json` output and exit codes, the points where the owner decides, and what stays human at the first production setup. Printed by `askfolio guide`. |
| `13-integration-guide.md` | Embedding the widget in a portfolio site, for an agent or a person working in the site's repository: a running service, the widget file and its pin, the embedding, the site's side of security, the checks and the stop points. Printed by `askfolio guide integration`. |
| `14-headless-client.md` | Building a site's own chat interface on the headless client (D13): the client's API, its session and storage, Turnstile, the stream and its failures, Markdown rendering, and what the integrator owns (the disclosure, safe rendering, rule 1, accessibility). Printed by `askfolio guide headless`. |
| `decisions/` | One ADR per decision, with context, decision, consequences. |
| `AGENTS.md` | How to work in this repository: tooling, conventions, what never to do, where to look first. |
