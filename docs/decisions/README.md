# Decisions

One short architecture decision record (ADR) per decision taken during the design of Askfolio (October 2026). `docs/02-architecture.md` is the binding synthesis of these decisions.

## Index

| ID | Title | Date | Summary |
|---|---|---|---|
| [D1](D01-agentic-retrieval-no-rag.md) | Agentic retrieval, no RAG or embeddings | 2026-10-19 | The agent explores the snapshot with three read-only tools; no vector store. |
| [D2](D02-openai-compatible-llm-interface.md) | OpenAI-compatible LLM interface; the provider is configuration | 2026-10-19 | Base URL, key and model are settings; OpenRouter with DeepSeek V4.1 Flash by default. |
| [D3](D03-owner-built-snapshot-shipped-in-image.md) | Snapshot built on the owner's machine, incremental per project, shipped in an owner image | 2026-10-19 | The CLI builds incrementally on the owner's machine and ships the snapshot read-only inside an owner image `FROM` the generic service image; the host never holds git credentials. |
| [D4](D04-generated-cards-injected-when-relevant.md) | Auto-generated cards, injected only when relevant | 2026-10-19 | `CARD.md` per project from public prompts; the scope block carries only the relevant card, profile or index. |
| [D5](D05-no-derived-static-views.md) | No derived static views | 2026-10-19 | No trees, signatures or metrics; cards plus exploration are enough at this traffic. |
| [D6](D06-validation-layer-before-sending.md) | Validation layer before sending | 2026-10-19 | Private-tier answers pass a pre-check and a judge, with a bounded rewrite loop, before being sent. |
| [D7](D07-generous-abuse-limits.md) | Abuse limits are necessary but generous | 2026-10-19 | Three levels of hard ceilings, all configurable, never in the way of a curious recruiter. |
| [D8](D08-on-demand-evaluation.md) | On-demand evaluation command, not CI | 2026-10-19 | `askfolio eval` runs manually on model or prompt changes; tests use a mock model. |
| [D9](D09-three-project-tiers.md) | Three project tiers | 2026-10-19 | `public`, `private`, `summary-only`; hidden projects are simply not declared. |
| [D10](D10-typescript-and-vercel-ai-sdk.md) | TypeScript end to end, with the Vercel AI SDK | 2026-10-20 | One language and one Zod contract across widget, service and CLI; Node 26 everywhere; an explicit `@ai-sdk/openai-compatible` provider instance, never a bare model string. |
| [D11](D11-decisions-api-judge-rich-rubric.md) | Judge: OpenAI Decisions API with a rich rubric | 2026-10-20 | `gpt-6-luna` rejects raw and disguised code; no Jev, no fingerprint filter. |
| [D12](D12-no-canaries.md) | No canaries | 2026-10-20 | Projects that would need canaries are `summary-only` instead. |
| [D13](D13-separate-open-source-project.md) | Separate open-source project; the portfolio consumes the widget | 2026-10-20 | Askfolio is its own monorepo, shipped as a Docker image and a widget script. |
| [D14](D14-judge-fixed-no-fallback.md) | Judge fixed on the Decisions API in V1, no fallback | 2026-10-20 | Provider flexibility applies to the main agent only; a generic judge is backlog. |
| [D15](D15-job-offer-without-url-fetch.md) | Job offer without URL fetching in V1 | 2026-10-20 | Pasted text or PDF only; URL fetching and its SSRF defences are backlog. |
| [D16](D16-languages.md) | Languages | 2026-10-20 | English project, French and English widget chrome, answers in the visitor's language; `lang` is not sent to the agent. |
| [D17](D17-owner-side-features.md) | Owner-side features in V1 | 2026-10-20 | Anonymous question log in the state store, read with `log export`; unanswered-question alerts and contact capture no. |
| [D18](D18-fly-io-machines-hosting.md) | Hosting on one stateless Fly.io machine | 2026-10-20 | One suspended shared-cpu-1x machine, 512 MB to start, no volume, placed with the region expression `cdg,eu`; a region outage is a one-command clone. |
| [D19](D19-convex-state-store.md) | State in Convex, behind a `StateStore` interface | 2026-10-21 | Sessions, conversations, counters, ledger, salts and question log in Convex (EU), atomic mutations, retention crons, secret-gated functions, package `@askfolio/state`. |
| [D20](D20-degraded-mode-without-state-store.md) | Degraded mode when the state store is unreachable | 2026-10-21 | The service falls back to an in-memory store with a reduced daily budget and reports it in `GET /v1/health`. |
| [D21](D21-card-writers-api-or-local-agent.md) | Cards written through the API or by a local agent | 2026-11-03 | Amends D4: `build --cards api` (default) or `--cards local` with cards a local agent writes from `card prepare`; one schema, one set of checks, one layout; provenance on each card; generous API inputs; operator guide in `docs/12`. |
| [D22](D22-headless-client-next-to-the-widget.md) | A headless client next to the widget | 2026-11-16 | Amends D13: two integration options, the widget and a client with no visuals built inside `packages/widget`; how rules 1 and 13 read outside the widget; the client's session may outlive a page in `sessionStorage`, the widget's stays in memory. |
| [D23](D23-cards-written-by-a-local-agent-only.md) | Cards written by a local agent only | 2026-11-24 | Amends D21: the API card writer is removed with its inputs, budgets and settings; every card comes from `card prepare`, a local agent and `card check`; no compatibility path; the agentic API writer is rejected. |
| [D24](D24-owner-context-in-a-card.md) | The owner's context in a card, and limits as guardrails | 2026-11-27 | Amends D21: owner notes kept in the workspace and handed to the card writer; `Role and context` is the owner's word, the rest comes from the files; schema and owner-field maxima go, one size guardrail (40,000 characters by default) replaces them; names approved by the owner, an independent review before theirs. |
| [D25](D25-owner-limits-on-a-card.md) | What an owner does not want a card to name | 2026-11-29 | Amends D24: three keys, `card.restrictions` (the owner's sentences, followed by the card writer), `card.forbiddenTerms` (whole words, compared without case) and `card.forbiddenPatterns` (regular expressions), which `card check`, `build` and `push` refuse in a card and in its index line, never written outside the workspace; the owner's section may state the day of the last commit; card prompts at version 5. |
| [D26](D26-the-assistant-knows-what-it-is.md) | The assistant knows what it is and what it has | 2026-11-29 | Amends D4: the system prompt says what the assistant runs on, what the visitor sees, what a project's summary and files are for; attribution follows what the answer used; the ban on "the card" goes; questions about the assistant are in scope. |
| [D27](D27-private-tier-protects-copyable-code.md) | The private tier protects code that can be copied, not technical words | 2026-11-30 | Amends D6, D11 and D26: the goal is to keep copyable code from the visitor and make rebuilding the program laborious, not perfect secrecy; names, options, a single ordinary value and the invocation of one tool pass the validation layer, while the assistant's instructions keep asking for prose; the pre-check rejects alone only what is large and obvious, the judge no longer rejects on doubt; no check fails an answer on a file name; the evaluation measures benign technical questions too. |
| [D28](D28-judge-failure-is-an-error.md) | A judge failure ends the turn with an error, not with the private-code refusal | 2026-12-01 | Amends D11 and D6: when the validation cannot conclude (a judge call fails after its retry, or a rewrite's model call fails), the turn ends with the error `service_unavailable` and nothing is delivered or saved; the fixed refusal keeps the case it describes, rewrites exhausted; a rejection wins over a failure of the same round. |
| [D29](D29-per-question-ceilings-are-safety-nets.md) | The ceilings of one question are safety nets, not rations | 2026-12-01 | Amends D7: the ceilings of a single question (steps, tool results, lines per read, output tokens, time) guard against a runaway loop and are set well above what a demanding legitimate question measured needed; the forced answer stays as the last net and says nothing of a budget; the reasoning effort is a stated setting; cost is controlled above the question (daily budget, key limit, quotas, and a spend ceiling per visitor in its own task). |
| [D30](D30-github-releases-and-the-version-rule.md) | The widget and the client distributed by GitHub release; the version rule | 2026-12-02 | Amends D13 and D22: no npm package, every package private; from `v0.2.0` on, a GitHub release on the tag of each production push carries the built files of the widget and the headless client; one version for the repository, the version of the next release, moved right after each release; minor for a change of behaviour, a default, the API or the operator's configuration, patch for a correction. |
| [D31](D31-spend-ceiling-per-visitor.md) | A spend ceiling per visitor and per day, shown as a share used | 2026-12-04 | Amends D7 and D29: `ASKFOLIO_VISITOR_DAILY_BUDGET_USD` (1.00 USD) per IP hash and UTC day, no reservation, refused as a quota (`429` until 00:00 UTC); the daily budget moves to 4.00 USD; clients receive the visitor's share as a whole percentage in a new field, and the service's budget in three states (`near_limit` from 75 percent) in the one field `budget`; a gauge from 50 percent, a message at 100 with the local hour; the model is told nothing. |

## Format

Each record has a title, a status, a date, then three sections:

- **Context**: the forces and the alternatives that were rejected, with reasons.
- **Decision**: what is decided, precisely.
- **Consequences**: positive, negative, and follow-ups for other documents.

## Adding or changing a decision

- A change to `docs/02-architecture.md` requires a decision record. Add the next number (D22, D23, ...) with the file name `D<nn>-<kebab-slug>.md` and a row in the index above.
- A decision is never edited to say something else. To reverse one, add a new record and set the old one's status to `superseded by D<nn>`.
- Keep records between 25 and 60 lines. Detailed contracts belong in the numbered documents, not here.
