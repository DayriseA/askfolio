# Decisions

One short architecture decision record (ADR) per decision. D1 to D18 map one to one to the decisions taken during the design discussion of October 2026; D19 onwards record later changes. `docs/02-architecture.md` is the binding synthesis of these decisions.

## Index

| ID | Title | Date | Summary |
|---|---|---|---|
| [D1](D01-agentic-retrieval-no-rag.md) | Agentic retrieval, no RAG or embeddings | 2026-10-19 | The agent explores the snapshot with three read-only tools; no vector store. |
| [D2](D02-openai-compatible-llm-interface.md) | OpenAI-compatible LLM interface; the provider is configuration | 2026-10-19 | Base URL, key and model are settings; OpenRouter with DeepSeek V4.1 Flash by default. |
| [D3](D03-maintainer-built-incremental-snapshot.md) | Snapshot built by a maintainer command, incremental per project | 2026-10-19 | The CLI builds on the owner's machine and ships changed projects; the host never holds git credentials. Transport superseded by D20. |
| [D4](D04-generated-cards-injected-when-relevant.md) | Auto-generated cards, injected only when relevant | 2026-10-19 | `CARD.md` per project from public prompts; the scope block carries only the relevant card, profile or index. |
| [D5](D05-no-derived-static-views.md) | No derived static views | 2026-10-19 | No trees, signatures or metrics; cards plus exploration are enough at this traffic. |
| [D6](D06-validation-layer-before-sending.md) | Validation layer before sending | 2026-10-19 | Private-tier answers pass a pre-check and a judge, with a bounded rewrite loop, before being sent. |
| [D7](D07-generous-abuse-limits.md) | Abuse limits are necessary but generous | 2026-10-19 | Three levels of hard ceilings, all configurable, never in the way of a curious recruiter. |
| [D8](D08-on-demand-evaluation.md) | On-demand evaluation command, not CI | 2026-10-19 | `askfolio eval` runs manually on model or prompt changes; tests use a mock model. |
| [D9](D09-three-project-tiers.md) | Three project tiers | 2026-10-19 | `public`, `private`, `summary-only`; hidden projects are simply not declared. |
| [D10](D10-typescript-and-vercel-ai-sdk.md) | TypeScript end to end, with the Vercel AI SDK | 2026-10-20 | One language and one Zod contract across widget, service and CLI; an explicit `@ai-sdk/openai-compatible` provider instance, never a bare model string. |
| [D11](D11-decisions-api-judge-rich-rubric.md) | Judge: OpenAI Decisions API with a rich rubric | 2026-10-20 | `gpt-6-luna` rejects raw and disguised code; no Jev, no fingerprint filter. |
| [D12](D12-no-canaries.md) | No canaries | 2026-10-20 | Projects that would need canaries are `summary-only` instead. |
| [D13](D13-separate-open-source-project.md) | Separate open-source project; the portfolio consumes the widget | 2026-10-20 | Askfolio is its own monorepo, shipped as a Docker image and a widget script. |
| [D14](D14-judge-fixed-no-fallback.md) | Judge fixed on the Decisions API in V1, no fallback | 2026-10-20 | Provider flexibility applies to the main agent only; a generic judge is backlog. |
| [D15](D15-job-offer-without-url-fetch.md) | Job offer without URL fetching in V1 | 2026-10-20 | Pasted text or PDF only; URL fetching and its SSRF defences are backlog. |
| [D16](D16-languages.md) | Languages | 2026-10-20 | English project, French and English widget chrome, answers in the visitor's language; `lang` is not sent to the agent. |
| [D17](D17-owner-side-features.md) | Owner-side features in V1 | 2026-10-20 | Anonymous question log yes; unanswered-question alerts and contact capture no. |
| [D18](D18-fly-io-machines-hosting.md) | Hosting on Fly.io Machines | 2026-10-20 | One suspended shared-cpu-1x machine in Paris with a small volume, 512 MB to start. Volume and placement amended by D21, state by D22. |
| [D19](D19-node-26-runtime.md) | Node.js 26 as the runtime | 2026-10-20 | Node 24 enters maintenance on 2026-10-20 and Node 26 becomes LTS on 2026-10-28; the runtime is Node 26 everywhere, amending D10 on that point. |
| [D20](D20-snapshot-shipped-in-owner-image.md) | Snapshot shipped in an owner image | 2026-10-21 | The CLI builds an owner image `FROM` the generic service image with the snapshot read-only inside and deploys it; no `snapshot apply`, no hot swap. Supersedes the transport of D3. |
| [D21](D21-stateless-fly-machine-without-volume.md) | One stateless Fly machine, without a volume | 2026-10-21 | One suspended shared-cpu-1x machine, no volume, placed with the region expression `cdg,eu`; a region outage is a one-command clone. Amends D18. |
| [D22](D22-convex-state-store.md) | State in Convex, behind a `StateStore` interface | 2026-10-21 | Sessions, conversations, counters, ledger, salts and question log in Convex (EU), atomic mutations, retention crons, secret-gated functions, new package `@askfolio/state`. |
| [D23](D23-degraded-mode-without-state-store.md) | Degraded mode when the state store is unreachable | 2026-10-21 | The service falls back to an in-memory store with a reduced daily budget and reports it in `GET /v1/health`. |

## Format

Each record has a title, a status, a date, then three sections:

- **Context**: the forces and the alternatives that were rejected, with reasons.
- **Decision**: what is decided, precisely.
- **Consequences**: positive, negative, and follow-ups for other documents.

## Adding or changing a decision

- A change to `docs/02-architecture.md` requires a decision record. Add the next number (D20, D21, ...) with the file name `D<nn>-<kebab-slug>.md` and a row in the index above.
- A decision is never edited to say something else. To reverse one, add a new record and set the old one's status to `superseded by D<nn>`.
- Keep records between 25 and 60 lines. Detailed contracts belong in the numbered documents, not here.
