# D9 — Three project tiers

- **Status:** accepted
- **Date:** 2026-10-19

## Context

The baseline rule from the research is that anything the agent can read, a determined visitor will eventually read. That rule fits public repositories but would exclude private work entirely. Research report 07 proposed a tier taxonomy in the configuration and showed that build-time cards bring literal leakage close to zero by keeping private code out of the runtime context. The owner wants a middle ground: some private projects should be explorable by the agent with output checks (calculated risk), others should exist only as a description. Truly secret work should simply not be in the snapshot.

## Decision

Every project in `askfolio.yaml` has exactly one tier:

| Tier | On the host | The agent can | The visitor can receive |
|---|---|---|---|
| `public` | `CARD.md`, `meta.json`, `files/` | read everything | excerpts and quotes |
| `private` | `CARD.md`, `meta.json`, `files/` | read everything | descriptions only; no code, enforced by the validation layer (D6) |
| `summary-only` | `CARD.md`, `meta.json`, no `files/` | read the card only | the card's content |

`summary-only` cards are generated on the owner's machine from the full repository, which is then dropped; the code never leaves the owner's machine. A project the owner wants hidden is not declared at all. The journal left the names to confirm; `docs/02-architecture.md` fixes them as `public`, `private` and `summary-only`.

## Consequences

### Positive

- The owner chooses the risk per project, in configuration.
- `summary-only` gives a strong guarantee with no runtime machinery.
- The validation policy has a simple trigger: touching a `private` project's `files/`.

### Negative

- `private` carries residual risk (described logic, judge errors), accepted by the owner.
- Changing a tier forces a rebuild of that project.

### Follow-ups

- `docs/04-snapshot-and-manifest.md` defines tier semantics in the schemas; `docs/05-agent-runtime.md` defines the validation trigger and the sources listing per tier.
