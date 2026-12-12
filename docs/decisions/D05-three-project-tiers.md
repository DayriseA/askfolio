# D5 — Three project tiers; no canaries

- **Status:** accepted
- **Date:** 2026-10-19

## Context

Anything the agent can read, a determined visitor will eventually read. That rule fits public repositories but would exclude private work entirely. The owner wants a middle ground: some private projects explorable by the agent with output checks (a calculated risk), others present only as a description. Truly secret work should simply not be in the snapshot.

Canaries in private repositories were considered: plausible files with uniquely named functions and random tokens, so that any appearance in an answer or a card raises an alert. A canary only proves literal leakage, not paraphrase, and it requires modifying the owner's repositories and maintaining a detection index and an alerting path. The projects that would deserve that protection are exactly those whose code should not be on the host at all.

## Decision

Every project in `askfolio.yaml` has exactly one tier:

| Tier | In the snapshot | The agent can | The visitor can receive |
|---|---|---|---|
| `public` | `CARD.md`, `meta.json`, `files/` | read everything | excerpts and quotes |
| `private` | `CARD.md`, `meta.json`, `files/` | read everything | descriptions, no code that can be copied, enforced by the validation layer (D8) |
| `summary-only` | `CARD.md`, `meta.json`, no `files/` | read the card only | the card's content |

- The code of a `summary-only` project never enters a snapshot, so it is never deployed: not in an image, not on the host, not in the state store (`AGENTS.md` rule 8). Its card is written on the owner's machine from the filtered and scanned copy of the repository (D6); what the owner's local tools do with that code is the owner's choice and depends on their provider's terms.
- A project the owner wants hidden is not declared at all.
- There are no canaries. A project sensitive enough to justify them is declared `summary-only`, so no code from it exists at runtime.

## Consequences

### Positive

- The owner chooses the risk per project, in configuration.
- `summary-only` gives a strong guarantee with no runtime machinery.
- The validation policy has a simple trigger: a scope that is a `private` project, even when no file is read, or a turn that touches a `private` project's `files/`.
- No change to the owner's repositories and no detection index or alerting path to maintain.

### Negative

- `private` carries residual risk (described logic, judge errors), which the owner accepts.
- There is no tripwire proving that private code leaked; detection relies on the validation layer and on evaluation runs (D10).
- Changing a tier forces a rebuild of that project.

`docs/04-snapshot-and-manifest.md` section 8 defines the tier semantics; `docs/05-agent-runtime.md` section 5.1 the validation trigger.
