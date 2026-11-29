# D24 — The owner's context in a card, and limits as guardrails

- **Status:** accepted
- **Date:** 2026-11-27
- **Amends:** D21 (what a card is written from)

## Context

A card is written from the filtered files of a project and from three short owner fields of `askfolio.yaml`: `card.role` and `card.context`, 300 characters each, and `card.facts`. Some of what a visitor asks cannot be read in a repository: what a training project was meant to teach and which skills it validated, what a school or a client provided and what the owner wrote, who else contributed. The owner knows it, and may hold documents about it. Today there is nowhere to put it: the prompt forbids the writer to state a role or a date the inputs do not hold, the number check refuses a figure that is not in the inputs, and nothing in a card tells what the owner states from what the files show. The owner's own card for a training project says "Role: Student. Context: Training projects." and no more.

The owner operates Askfolio through an agent, in conversation (`docs/12-operator-guide.md`), and does not write `askfolio.yaml` by hand. The length limits of the card schema and of the owner fields were set to save tokens; with cards written by agents they cost quality, and a thin card sends the runtime agent to its tools for what the card should have said.

Rejected alternatives:

- **Letting the writing agent use what the owner says in the conversation.** Nothing would keep it: the card would lose it at the next prompt version, the checks could not accept its numbers and dates, and the card would not follow its public prompt.
- **Longer fields in `askfolio.yaml` only.** A manifest is the wrong place for pages of prose, and it gives no home to what an agent drafts from the owner's material.
- **A second section for the owner's context**, next to `Role and context`. Two sections with the same subject; one section that is the owner's word is simpler to state and to check.
- **A deterministic check on names of people and organisations.** A program cannot tell a name; a list of approved names would catch only those already declared.
- **A limit in tokens, counted by a tokenizer.** The count depends on the model, which is configuration; a dependency for an estimate that characters give within the precision a guardrail needs.

## Decision

- **Owner notes.** A project may have a notes file in the workspace, named by `askfolio.yaml`, in any language: the owner's context for its card. An agent drafts it from what the owner says and gives (documents, images, messages); the owner approves it, as for the profile. `card prepare` copies it into the prepared directory, where it is authoritative like the `card` overrides; it is scanned like the profile; it is an input of the card's key and of the number check. The material the owner gives is never copied into the snapshot; the notes reach it only through the card.
- **One section is the owner's word.** `Role and context` becomes the owner's section, and its title says so. It holds what the writer states from `card.role`, `card.context` and the notes, then the owner's `card.facts`, verbatim. Every other section comes from the project's files and states nothing whose only source is the owner. The runtime agent attributes to the owner what it takes from that section, when that reads naturally.
- **Limits are guardrails.** The maxima of the card schema go (`whatItIs`, `highlights`, the `architecture` and `modules` of `summary-only`), and so do the length and count limits of `card.role`, `card.context` and `card.facts`. Minima stay, and `oneLiner`, which is a format. One guardrail replaces them: a rendered card holds at most 40,000 characters by default (about 10,000 tokens), a value of `askfolio.yaml` the owner may raise; the notes have a limit of the same kind. `card check` reports a card's size in characters with an estimate in tokens.
- **Third parties are the owner's call.** Nothing forbids naming a person or an organisation. The operating agent lists every such name the notes or the card hold and the owner approves them before the review; email addresses, phone numbers and postal addresses keep the scan and `scan.allow`. Material the owner gives is summarised, and quoted only on the owner's request.
- **An independent review before the owner's.** After the checks pass, a separate agent reviews each written card against a fixed list; its report goes to the owner with the card.
- The agent may read the history of a project's source repository when the owner's context calls for it; what it finds enters the notes only once the owner confirms it.

## Consequences

### Positive

- A card can say what only the owner knows, and says that the owner states it.
- The owner works in conversation: the agent keeps the notes, the checks and the review.
- Cards as long as their project needs; one limit to reason about.

### Negative

- What the notes hold is public through the card, for every tier, and no check proves it true: the owner's review is the control. For names, the guard is an instruction and a second reading, not a check.
- The card prompts, the card layout and the system prompt change: every card is written or checked again once, and the evaluation `AGENTS.md` asks for runs.
- A larger card costs tokens in every turn of its scope; the guardrail bounds it, it does not optimise it.

### Follow-ups

- `docs/02-architecture.md`: the glossary entry of Card, section 5.1 (the workspace), section 10 (rules).
- `docs/04-snapshot-and-manifest.md` sections 1, 5.1 and 6; `docs/05-agent-runtime.md` (the system prompt); `docs/07-maintainer-cli.md` (`card prepare`, `card check`, `build`); `docs/12-operator-guide.md` (the owner's context, the names, the independent review).
- The card prompts and the system prompt at a new version.
