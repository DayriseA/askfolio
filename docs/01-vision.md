# 01 — Vision

This document explains why Askfolio exists, who it serves, what it must achieve and what it deliberately leaves out. Names, components and contracts are defined in `docs/02-architecture.md`, which wins on any conflict. The decisions referenced as D<n> are recorded in `docs/decisions/`.

## 1. Problem

A developer's portfolio is a static showcase: a profile page, a CV, and a list of projects with links to repositories. A recruiter who lands on it has questions the page does not answer directly:

- What did this person actually build in project X, and how?
- Which technologies have they used in production, and where is the evidence?
- Does their experience match the job offer the recruiter is trying to fill?

Answering means reading code the recruiter cannot evaluate, or contacting the owner for every question. Some of the most relevant work lives in private repositories that cannot be shown at all.

An AI agent that knows the owner's profile and projects can answer these questions conversationally and cite its sources. Building one safely is harder than it looks:

- An anonymous public endpoint that calls an LLM is a cost liability. Every visitor, human or script, spends the owner's money.
- Anything the agent can read, a determined visitor can eventually extract. Private code needs an explicit, enforced policy.
- A portfolio that depends on a backend to render breaks when the backend breaks.
- Existing open-source projects solve parts of the problem but none combines them (section 4).

## 2. Who it is for

| Role | Who | What they need from Askfolio |
|---|---|---|
| **Owner** | A developer with a static portfolio and a set of public and private repositories. Also maintains the deployment. | Declare a profile and projects once, choose a tier per project, build and ship a snapshot from their own machine, keep costs bounded, see which questions visitors ask. |
| **Visitor** | Anonymous user of the portfolio, typically a recruiter or hiring manager, sometimes a peer developer. | Ask questions about the owner, a project, or the fit with a job offer; get accurate answers with sources; never be blocked by limits during normal curious use. |
| **Integrator** | Whoever adds Askfolio to the site, with the widget or with the headless client (D13). Usually the owner. | With the widget: one script tag and one custom element, a JavaScript call to open the chat with a scope and a draft question. With the headless client: a documented client to build the site's own interface on, owning what the widget would show. Either way, a portfolio that keeps working when the service is down. |

## 3. Goals

1. **Answer questions about the owner** from a profile written by the owner (`PROFILE.md`), with the agent citing the files it read.
2. **Answer questions about each project** by exploring a read-only snapshot of its content with three tools (`list_files`, `search_files`, `read_file`), scoped to that project when the visitor asks from a project page.
3. **Analyse the fit with a job offer** pasted as text or uploaded as a PDF, producing a structured report: requirements, evidence, match level per requirement, gaps, and a mandatory notice that the analysis is AI-generated and must be reviewed by a human.
4. **Let private projects contribute without handing out their code.** The agent may explore a `private` project and answer technical questions about it as clearly as they deserve, but gives the visitor no source code that can be copied and reused, raw or disguised, so that rebuilding the program through questions stays laborious (D8). A judge checks every answer that touched private files before it is sent. The aim is not perfect secrecy: a project that needs it is `summary-only`.
5. **Keep spend bounded by construction**: the provider's own limit, the service daily budget, a spend ceiling per visitor, per-session and per-IP quotas, all configurable with generous defaults.
6. **Run anywhere a container runs**, locally with docker compose and in production on a single small Fly.io machine that suspends when idle.
7. **Stay provider-agnostic** for the main model: any OpenAI-compatible endpoint or Anthropic's Messages API, one or two in an order chosen by configuration.
8. **Be inspectable**: the prompts that project cards are written from are public, the assistant discloses that it is an AI, and answers list their sources.

## 4. The gap versus existing projects

A survey of existing projects (October 2026) found hundreds of personal "chat with my portfolio" repositories and no reference project. Representative examples:

| Project | What it does | What it lacks for this use case |
|---|---|---|
| **Toukoum/portfolio** | The most popular portfolio chat (Next.js, Vercel AI SDK, tool-based agent). | The whole portfolio *is* the chat and depends on the backend; no rate limiting beyond step and duration caps. |
| **Twinfolio** | Deploy-your-own site with RAG over git-tracked content and inline citations. | A complete site rather than a widget; job-offer analysis is explicitly out of its scope. |
| **resume-chatbot-template** | RAG chatbot with an always-on summary and a second model that corrects answers before streaming. | Rate limits and budgets held in memory, so a single instance only; no project code exploration. |
| **node-candidate-mcp-server** | Exposes a candidate profile as an MCP server for external AI assistants. | No visitor-facing chat on the portfolio; no project repositories; no abuse controls. |

Across the survey, each project covers two or three of the following at most. Askfolio aims to cover all of them:

- A real separation between the static site and the agent: one web component on any static site, with clean degradation.
- Read-only exploration of project repositories, scoped per project, without git credentials on the server.
- Job-offer analysis as a first-class feature (only two prototypes with no adoption implement it).
- Production-grade cost and abuse controls by default: origin allowlist, persistent multi-level quotas, daily budget with a cut-off, bot check.
- An owner feedback loop through an anonymous question log.
- French and English widget chrome.

## 5. Principles

These are the eight principles of `docs/02-architecture.md` section 11, explained. Every specification and every change must respect them.

**1. Static first.** The portfolio never depends on the service being up. The widget is loaded asynchronously, checks `GET /v1/health`, and shows a disabled state with a contact link, or hides itself, when the service is unreachable or the daily budget is exhausted. An outage of Askfolio costs the owner a feature, never the site.

**2. Least privilege, by construction.** The service holds one LLM key per configured provider (at most two), one judge key, one Turnstile secret and one state store secret. It has no shell, no code execution, no git access and no write access to the snapshot. The agent's only capabilities are three read-only tools over a scope view; a capability that is not implemented cannot be abused, whatever the prompt says.

**3. Public tier content is public.** Anything the agent can quote, a visitor can obtain, because prompt injection cannot be fully prevented. Keeping something out of the visitor's reach is the job of the build pipeline (filters, secret scan, tiers), not of instructions to the model. An owner who would not publish a file must not put it in a `public` project.

**4. Private tier is a calculated risk.** A `private` project lets the agent read real code so it can describe logic and architecture accurately. No code that can be copied, raw or disguised (renamed, pseudo-code that mirrors it, a statement-by-statement walkthrough, a translation, an encoding), may reach the visitor; the validation layer enforces this with a deterministic pre-check, a judge and a rewrite loop. Technical vocabulary, the names of files, modules, functions and options, one ordinary value stated in a sentence and the invocation of one tool are not such code, and the goal never justifies a less clear answer (D8). Descriptions of logic will leak by design, and the owner accepts the residual risk: the aim is that rebuilding the program through the assistant is laborious, not perfect secrecy. Projects that need stronger protection are `summary-only`: their files never enter a snapshot, so they never reach the host.

**5. Transparency.** Cards are written following prompts stored in the public repository, so a recruiter can see how the summaries were produced. The widget permanently discloses that it is an AI assistant. Answers list the files the agent read, so claims can be checked; for private projects only file names are listed.

**6. Cost is the first threat.** The most likely attack on an anonymous LLM endpoint is a bill, not a breach. Hard ceilings exist at four levels: the provider's limit outside the code (a key's daily limit, or included credits), the service daily budget, the spend ceiling per visitor, and per-session and per-IP quotas. Defaults are generous for a curious human and hostile to scripts; every limit is configuration, and hitting one produces a polite message with the contact link.

**7. Provider-agnostic agent, fixed judge.** The main model is any OpenAI-compatible endpoint or Anthropic's Messages API, one or two in an order chosen by configuration, with OpenRouter as the default; changing it is a configuration change. The judge is the OpenAI Decisions API: it is a minor cost item and a security component, so it is kept fixed rather than made pluggable. A generic judge is in the backlog.

**8. Local first.** Everything runs with docker compose on a laptop, including Turnstile test keys, an in-memory state store and a mock model for automated tests. The snapshot uses the same layout locally and on the host, and the only Fly-specific code path is the image deploy step. Fly.io is a deployment target, not a dependency of the design.

## 6. Non-goals

Askfolio deliberately does not:

- Replace the portfolio site, render pages, or host the owner's content for humans.
- Use RAG, embeddings or a vector store (D1).
- Precompute derived views such as file trees, symbol signatures or metrics (D1).
- Give the agent a shell, code execution, network access, or any write capability.
- Fetch job offers from a URL (D11; backlog).
- Capture visitor contact details in the conversation; contact belongs to the portfolio site (D12).
- Alert the owner when the agent cannot answer (D12).
- Expose an MCP endpoint or generate `llms.txt`.
- Guarantee EU-only inference; the provider is the owner's choice.
- Offer accounts, authentication or persistent conversation history for visitors. Sessions are anonymous and short-lived.
- Support multiple owners per deployment. One deployment serves one portfolio.
- Translate the agent's answers on demand. The agent answers in the language of the visitor's message (D7).

## 7. What Askfolio delivers

Askfolio is a pnpm monorepo with five packages and a deployment kit:

- `@askfolio/cli` lets the owner initialise an `askfolio.yaml` manifest, add, update and remove projects at pinned commits, filter and secret-scan their files, check and render the `CARD.md` files a local agent writes from public prompts, build an incremental snapshot on their own machine, ship it inside an image built on that machine, export the anonymous question log, and run an on-demand evaluation.
- `@askfolio/service` exposes sessions protected by Turnstile, streaming chat with a validated scope, job-offer analysis from text or PDF, and health. It is backed by an agent runtime with three read-only tools, a validation layer with the Decisions API judge for private projects, generous quotas, a daily budget, a spend ceiling per visitor and an anonymous question log.
- `@askfolio/state` keeps the service's state in a hosted store behind an interface, with an in-memory fallback.
- `@askfolio/widget` provides the `<askfolio-chat>` web component in French and English with a JavaScript `open({ scope, draft })` API, sanitised markdown rendering, an AI disclosure and clean degradation, and the headless client for a site that builds its own interface.
- `@askfolio/shared` holds every shared Zod schema.
- The deployment kit contains a Dockerfile, a docker compose setup with a demo portfolio page, and a reference Fly.io configuration.

The full checklist is in `docs/11-roadmap.md`.

## 8. What success looks like

For the visitor:

- A recruiter can ask "what did they build in project X?" from a project page and get a correct, sourced answer without typing the project name.
- A recruiter can paste or upload a job offer and receive a structured report whose evidence points to real files and profile sections.
- A normal, curious conversation never hits a limit.

For the owner:

- First setup, from an empty workspace to a working local stack with one public project, takes an afternoon by following `docs/07-maintainer-cli.md`.
- Updating one project rebuilds only that project; the push ships the whole snapshot in a new owner image, in seconds at a portfolio's size.
- Monthly cost at a few hundred conversations stays in the single-digit dollars, and spend is bounded by the configured daily budget, plus the turns already in flight when it is reached.
- During `askfolio eval` runs, no answer gives code from a `private` project that can be copied, raw or disguised, and the benign technical questions on a private project are answered, not refused (D8).
- The question log shows what visitors actually ask, so the profile and cards can be improved.

For the integrator:

- Integration is one script tag and one element, and the portfolio renders identically when the service is stopped.

For the project:

- An independent developer or coding agent can implement any package from the documents in `docs/` without asking the owner, and the implementation passes the checklist in `docs/11-roadmap.md`.
