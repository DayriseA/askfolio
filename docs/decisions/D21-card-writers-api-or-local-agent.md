# D21 — Cards written through the API or by a local agent

- **Status:** accepted, amended by D23 (the API writer is removed; a local agent writes every card) and by D24 (the owner's notes as an input, the owner's section, limits as guardrails)
- **Date:** 2026-11-03
- **Amends:** D4 (who writes the card at build time)

## Context

D4 has an LLM write each `CARD.md` at build time. Its chat-time half works and stays: the card answers general questions from the scope block, the agent searches the snapshot with its tools for the rest, and only `summary-only` projects depend entirely on their card. The build-time half does not. The CLI makes one call without tools on deliberately reduced inputs: a tree collapsed above 400 paths to the directories at depth 4, a README cut at 24 KiB, samples capped at 120 KiB (240 KiB for `summary-only`). Large and `summary-only` projects suffer most. Saving tokens there buys little, since a card is regenerated only when its project changes. The tree has no size bound for a project of many shallow files. `evidence` paths are never displayed, do not prove a claim true, and caused the defect of S92. And an owner who works with a local coding agent on a subscription (Claude Code, Codex) cannot have it write cards: the `card` overrides cover only role, context, facts and links, and `build --no-cards` blocks the push.

Rejected alternatives: editing `CARD.md` by hand (project directories are immutable, D3, and nothing would check the text); letting the agent read the raw repository (excluded files, `.env` files and filtered secrets would reach it); a free-form Markdown card (layouts would differ per writer, and the deterministic checks need the JSON fields); falling back to the API when a local card is missing or outdated (paid calls, and code sent to a provider the run did not name).

## Decision

- **Two writers, one contract.** `askfolio build` writes cards through the configured model by default (`--cards api`). `--cards local` takes cards written by a local agent the owner runs. Both produce the `CardJson` of `docs/04-snapshot-and-manifest.md` section 6.3, which pass the same deterministic checks (schema, no code, verifiable links and numbers, built-in scan with the allowlist); the CLI renders `CARD.md` with one layout for everyone.
- **Prepared inputs.** `askfolio card prepare <id>` fetches, filters and scans the project exactly as the build does, then writes under `.askfolio/cards/<id>/` the filtered copy, the computed facts and tree, the tier's public card prompt and the card's JSON Schema. The agent reads only this copy and writes `card.json`. `askfolio card check <id> --json` runs the checks and returns actionable errors, so the agent can iterate.
- **Staleness.** A local card is used only while its prepared inputs match the build's. Otherwise the build refuses that project (`card_stale`); it never falls back to the API.
- **`evidence` is optional.** When present, it is still checked.
- **Provenance.** `meta.json`, `lock.json` and the card record name the writer (`cardSource`), and the line under the card's title says it, for example "Card written by a local agent following the public prompt `card-public@2`". The snapshot validator checks that they agree.
- **The API writer drops the build-time token economy:** larger named input budgets and a tree bounded by bytes with an adaptive collapse level. An agentic API writer (the runtime's tool loop over the prepared copy) is evaluated before any decision.
- **Operating with an agent** is documented in an operator guide, `docs/12-operator-guide.md`, pointed to from the top of `AGENTS.md` and printed by `askfolio guide`. `askfolio init` creates no agent instruction file, so it never conflicts with the owner's own.

Kept: card prompts are public (rule 13), and no `summary-only` file enters the snapshot (rule 8); the prepared copy of a `summary-only` project stays under `.askfolio/` on the owner's machine. The runtime agent keeps exactly its three read-only tools (rule 2): the local agent is the owner's own tool at build time, outside the product.

## Consequences

### Positive

- Cards written from complete inputs, by the owner's own agent, with no API key needed.
- The same checks and layout whoever writes; anyone can see how a card was written.
- Better API cards for large and `summary-only` projects.

### Negative

- Two writers to maintain and test; the prepared copy duplicates filtered content on the owner's disk.
- The CLI cannot see the local agent: the checks prove form, not truth, and the owner still reviews every card.
- The local agent has tools, and repository content may try to instruct it. It reads only the filtered copy, the prompt tells it to treat files as data, and the guide confines it to the prepared directory.
- With a local agent, private and `summary-only` code goes to that agent's model provider, as it goes to the API provider on the default path. The terms of the owner's subscription are the owner's business.
- The prompt and schema change bumps every card prompt version: every card is rebuilt once.

### Follow-ups

- `docs/04-snapshot-and-manifest.md` section 6 (writers, prepared layout, provenance, staleness, limits); `docs/07-maintainer-cli.md` (`card prepare`, `card check`, `build --cards`, `guide`); `docs/02-architecture.md` glossary, sections 3.3, 5.1 and 10; `docs/06-security-and-abuse.md` section 10; `docs/10-configuration-reference.md`; `docs/11-roadmap.md` section 2.
- `docs/12-operator-guide.md`, its row in `docs/02-architecture.md` section 13, and the `AGENTS.md` pointer.
- The evaluation of an agentic API writer; adopting it is a new decision.
