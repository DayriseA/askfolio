# D23 — Cards written by a local agent only

- **Status:** accepted, amended by D33 (the evaluation is graded by a local agent; the configured provider serves it only through the fallback grader)
- **Date:** 2026-11-24
- **Amends:** D21 (the two card writers)

## Context

D21 gave a card two writers: the API writer, the default, where the CLI makes one call without tools on a tree, a README and sampled files; and a local agent the owner runs on a complete prepared copy, iterating against `askfolio card check`. Three weeks later the owner, the only user so far, runs production on six cards that were all written locally; none came through the API.

The API writer is the weaker writer by construction: it cannot open a file the sampling left out, and it gets one repair. The only improvement D21 planned for it is an agentic API writer, that is a tool loop of our own in the CLI, doing what the owner's coding agent already does. Askfolio is for developers who publish their repositories, and such agents (Claude Code, Codex, OpenCode and others) are now ordinary tools for them. Keeping two writers costs code, input budgets, a second rebuild key, tests and a share of four documents, for a path nobody uses.

Rejected alternatives:

- **Keeping the API writer as a non-default or deprecated option.** It costs the same to maintain and to test, and it stays a second-class path.
- **An agentic API writer.** A second agent harness to build and secure inside the CLI, across the boundary between `service` and `cli`, to replace a tool the owner already has.
- **Reading API-written cards for a transition.** No such snapshot is in use. A snapshot ships in the same image as the service that reads it, and the state store holds nothing about cards, so no release ever meets an older snapshot.

## Decision

- **One writer.** Every card is written by a local agent the owner runs, from the directory `askfolio card prepare` prepares, and passes `askfolio card check`. The CLI makes no model call to write a card. `askfolio build` takes each card it must write from its prepared directory and refuses a missing or stale one, as D21 has it for `--cards local`; `--no-cards` stays.
- **Removed.** The API writer and everything that exists for it: the one-message delivery of the card prompts, the input assembly and its sampling and budgets, the card model setting, the API inputs version in the rebuild key, and `api` as a value of `cardSource` with its provenance line. `docs/04-snapshot-and-manifest.md` and `docs/07-maintainer-cli.md` state the resulting contract.
- **Kept from D21.** The prepared inputs, the deterministic checks, the staleness rule, the provenance line naming the public prompt and its version, optional `evidence`, the operator guide, and rule 8 for `summary-only` projects. Card prompts stay public (rule 13).
- **No compatibility path.** A snapshot or a `lock.json` that names an API-written card is invalid; its card is written again by a local agent.
- **The agentic API card writer is rejected**, not backlog: it leaves the roadmap's backlog for its rejected ideas.
- The configured LLM provider serves the service and `askfolio eval` only.

## Consequences

### Positive

- One path to write, check, test and document. Every card comes from complete inputs and an agent that iterates against the checks.
- `askfolio build` needs no model key and makes no paid call; its result depends only on the workspace.
- Less configuration and fewer limits; the rebuild key of a card no longer depends on who wrote it.

### Negative

- `askfolio build` cannot produce a card by itself. An owner without a coding agent cannot build a snapshot, and every new commit of a project needs an agent pass, since its card becomes stale; an agent run without interaction serves for that.
- The only writer is an agent with tools that reads repository content, which may try to instruct it. What D21 relied on becomes the only line of defence: the filtered copy, the prompt's rule that files are data, and the guide confining the agent to the prepared directory.
- Private and `summary-only` code always goes to the provider of the owner's agent, whose terms are the owner's business.
- The card prompts change, so their version is bumped and every card is written again once.
- Unchanged from D21: the CLI cannot see the agent, the checks prove form and not truth, and the owner reviews every card.

### Follow-ups

- `docs/02-architecture.md`: the glossary entry of Card, sections 3.3 and 3.6, section 10 (flowchart and rules).
- `docs/04-snapshot-and-manifest.md` sections 2, 3 and 6; `docs/07-maintainer-cli.md` (`build`, the environment table, troubleshooting); `docs/06-security-and-abuse.md` section 10; `docs/10-configuration-reference.md`; `docs/11-roadmap.md`; `docs/12-operator-guide.md`.
- The card prompts at a new version, and the evaluation run that `AGENTS.md` asks for after a prompt change.
