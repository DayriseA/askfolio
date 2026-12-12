# Decisions

One short architecture decision record (ADR) per decision that shapes Askfolio: what was decided, why, and which alternatives were set aside. `docs/02-architecture.md` is the binding synthesis of these decisions.

The records were consolidated at version 0.3 from the original design records, which remain readable at the tag `v0.3.0`.

## Index

| ID | Title | Date | Summary |
|---|---|---|---|
| [D1](D01-agentic-retrieval-three-read-only-tools.md) | Agentic retrieval with three read-only tools; no RAG, no derived static views | 2026-10-19 | The agent explores the snapshot with `list_files`, `search_files` and `read_file`; no vector store, no generated trees or metrics. |
| [D2](D02-typescript-and-vercel-ai-sdk.md) | TypeScript end to end, with the Vercel AI SDK | 2026-10-20 | One language and one Zod contract across widget, service and CLI; Node 26 everywhere; explicit provider instances, never a bare model string. |
| [D3](D03-llm-providers-failover-and-pricing.md) | LLM providers: configuration, ordered failover, pricing | 2026-10-19 | One or two providers, OpenAI-compatible and Anthropic, in a configured order with failover; one ledger; Anthropic calls priced from configured prices, the long-prompt factor following the model. |
| [D4](D04-owner-built-snapshot-shipped-in-image.md) | Snapshot built on the owner's machine, shipped in the owner image | 2026-10-19 | The CLI builds the snapshot incrementally on the owner's machine and ships it read-only in an owner image built `FROM` the generic image; the host never holds git credentials. |
| [D5](D05-three-project-tiers.md) | Three project tiers; no canaries | 2026-10-19 | `public`, `private` and `summary-only`, whose code never enters a snapshot; hidden projects are not declared; no canaries. |
| [D6](D06-project-cards.md) | Project cards: written by a local agent, the owner's context and limits | 2026-10-19 | A card per project, injected only in its scope, written by the owner's local agent from a prepared copy and checked by the CLI; one section is the owner's word; the owner's forbidden terms are checked. |
| [D7](D07-what-the-assistant-knows-and-languages.md) | What the assistant knows about itself; languages | 2026-10-20 | The system prompt says what the assistant is and holds, attribution follows what an answer used; English project, French and English widget, answers in the visitor's language. |
| [D8](D08-private-tier-validation.md) | Private-tier validation: pre-check, fixed judge, fail closed | 2026-10-19 | Copyable code from a private project never reaches the visitor: a pre-check, the Decisions API judge and a bounded rewrite loop; a validation that cannot conclude ends the turn with an error. |
| [D9](D09-cost-ceilings.md) | Cost ceilings | 2026-10-19 | Four levels of hard ceilings, among them a spend ceiling per visitor; the ceilings of one question are safety nets, not rations. |
| [D10](D10-on-demand-evaluation.md) | On-demand evaluation, graded by a local agent | 2026-10-19 | `askfolio eval` runs by hand, never in a pipeline; a separate local agent grades it, the API grader is the fallback. |
| [D11](D11-job-offer-without-url-fetch.md) | Job-offer analysis without URL fetching | 2026-10-20 | Pasted text or a PDF only; no outbound request on a visitor's behalf. |
| [D12](D12-owner-side-features.md) | Owner-side features: question log, no alerts, no contact capture | 2026-10-20 | An anonymous question log read with `log export`; no alerts, no contact capture. |
| [D13](D13-separate-project-widget-and-headless-client.md) | A separate open-source project; the widget and the headless client | 2026-10-20 | Askfolio is its own MIT monorepo; a portfolio embeds the widget or builds its own interface on the headless client, served from its own site. |
| [D14](D14-github-releases-version-rule-release-workflow.md) | Distribution by GitHub release, the version rule, the release workflow | 2026-12-02 | No npm package; one version for the repository, released by a workflow on its tag under strict limits. |
| [D15](D15-hosting-state-and-degraded-mode.md) | Hosting on one Fly machine, state in Convex, degraded mode | 2026-10-20 | One suspended Fly machine with no volume; state in Convex behind `StateStore`, compatibility with the running image preferred; an in-memory fallback with a reduced budget. |

## Format

Each record has a title, a status, a date (that of the earliest decision it holds), then three sections:

- **Context**: the forces and the alternatives that were rejected, with reasons.
- **Decision**: what is decided, precisely.
- **Consequences**: positive and negative.

## Adding or changing a decision

- A record is edited to stay accurate when its decision is refined in a way compatible with its intent.
- A new record, with the next number, the file name `D<nn>-<kebab-slug>.md` and a row in the index above, is added only when a change overturns that intent.
- A record that a new one overturns is rewritten or removed in the same change, so the set always describes the current state.
- Git keeps the earlier wording.
- Keep records short: detailed contracts belong in the numbered documents, not here.
