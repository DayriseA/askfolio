# D6 — Project cards: written by a local agent, the owner's context and limits

- **Status:** accepted
- **Date:** 2026-10-19

## Context

Most recruiter questions about a project are basic: what it does, the stack, the owner's role, the interesting choices. A pre-digested summary per project answers them without a tool call. Injecting every summary into every prompt would waste tokens and dilute project-scoped conversations, and prompt caching needs a stable prefix, so whatever varies per scope comes after the common block. Recruiters may doubt summaries an AI writes about its own owner; making the writing process inspectable addresses that.

Who writes the card matters. A single model call without tools, on a sampled tree, a truncated README and a few files, cannot open a file the sampling left out. A coding agent that reads a complete filtered copy and iterates against deterministic checks writes better cards, and the developers Askfolio is for already run such agents (Claude Code, Codex, OpenCode and others).

Some of what a visitor asks cannot be read in a repository: what a training project was meant to teach, what a school or a client provided, who else contributed. The owner knows it. An owner may also need a card to leave something unnamed, such as a client's company, and that limit must survive the next writer and the next prompt version.

Rejected alternatives:

- **Editing `CARD.md` by hand**: project directories are immutable (D4), and nothing would check the text.
- **Letting the writer read the raw repository**: excluded files, `.env` files and filtered secrets would reach it.
- **A free-form Markdown card**: layouts would differ per writer, and the deterministic checks need structured fields.
- **A card writer inside the CLI that calls the configured LLM**, with or without a tool loop: a second agent harness to build and secure inside the CLI, to replace a tool the owner already has.
- **Using what the owner says in conversation directly**: nothing would keep it, and the checks could not accept its numbers and dates.
- **A deterministic check on names of people and organisations**: a program cannot tell a name.
- **Forbidden terms matched as substrings**: a short term would refuse cards that never meant it (`nova` in "innovate").
- **Giving the owner's limits to the runtime assistant**: they would sit in the prompt of a public service.

## Decision

- **One card per project, injected only when relevant.** `CARD.md` summarises a project; `PROFILE.md`, written by the owner, is kept apart; `index.md` lists every project in one line. The scope block, right after segment 1, is `PROFILE.md` for scope `profile`, the project's `CARD.md` and `meta.json` summary for `project:<id>`, and `index.md` for `all`, where the agent reads cards with `read_file` like any file.
- **Written by a local agent only.** `askfolio card prepare <id>` fetches, filters and scans the project exactly as the build does and writes, under `.askfolio/cards/<id>/`, the filtered copy, the computed facts and tree, the tier's public card prompt and the card's JSON Schema. A local agent the owner runs reads only that directory and writes `card.json`; `askfolio card check <id>` runs the checks and returns actionable errors until the card passes. The CLI makes no model call to write a card; `build` takes each card from its prepared directory and refuses a missing or stale one.
- **One contract.** Every card is a `CardJson` object that passes the same checks (schema, no code, verifiable links and numbers, built-in scan) and is rendered by the CLI with one layout. The provenance line under the title names the public prompt and its version.
- **Public, versioned prompts** in `packages/cli/prompts/` (`AGENTS.md` rule 13). The prompt version is recorded in `meta.json`; a new version makes every card stale once.
- **The owner's context.** A project may name owner notes, a file of the workspace in any language that an agent drafts from what the owner says and gives and the owner approves. They reach the writer as authoritative inputs, apart from the files, and are scanned like the profile; the material the owner gives never enters the snapshot. One section of the card, `Role and context, as stated by the owner`, holds what the owner states (`card.role`, `card.context`, the notes, then `card.facts` verbatim) and says so; every other section comes from the project's files.
- **Third parties are the owner's call.** The operating agent lists every name of a person or an organisation the notes or the card hold, and the owner approves them. An independent agent reviews each card against a fixed list before the owner's review.
- **The owner's limits.** `card.restrictions` (sentences in the owner's words), `card.forbiddenTerms` (words matched as whole words, without case) and `card.forbiddenPatterns` (ECMAScript regular expressions). The writer follows the three in every field. `card check`, `build` and `push` refuse a card, or its line of `index.md`, that holds a forbidden term or matches a forbidden pattern, with a message that names the key and never the term. Terms and patterns are private: they exist only in `askfolio.yaml` and the prepared directory.
- **Operating with an agent.** The operator guide, `docs/12-operator-guide.md`, printed by `askfolio guide`, gives an agent the routine. `askfolio init` creates no agent instruction file, so it never conflicts with the owner's own.
- **Limits are guardrails.** The card schema has minima and no maxima, apart from `oneLiner`, which is a format. One guardrail bounds a rendered card, 40,000 characters by default, which the owner may raise; the notes have one of the same kind.

## Consequences

### Positive

- Basic questions are answered from the scope block without a tool call; prompts stay small and the common prefix stays cacheable across scopes.
- Every card comes from complete inputs and an agent that iterates against the checks; anyone can read the prompt that produced it.
- `build` needs no model key and makes no paid call.
- A card can say what only the owner knows, and says that the owner states it; an owner's limit survives the next writer and the next prompt version.

### Negative

- An owner without a coding agent cannot complete a snapshot. A card becomes stale when an input of its key changes, the filtered content of the project among them (the complete list is in `docs/04-snapshot-and-manifest.md` section 6.6); a new commit that changes only excluded files keeps the card current, and a commit that changes the filtered content needs an agent pass. `build --no-cards` builds the files without taking cards and marks every project whose card is pending, whether it keeps its earlier card or gets the placeholder; `push` refuses any pending card (`card_pending`).
- The CLI cannot see the agent: the checks prove form, not truth, and the owner reviews every card. Repository content may try to instruct the agent; the filtered copy, the prompt's rule that files are data and the guide's confinement to the prepared directory are the defence.
- The files the agent reads, private and `summary-only` code included, go to the provider of the owner's agent, from the owner's machine; which agent and which terms are the owner's choice.
- What the notes hold is public through the card, for every tier, and no check proves it true. For names, the guard is an instruction and a second reading, not a check.
- The limits cover the card and the index only: the files of a `public` or `private` project may still hold a forbidden term, and the runtime assistant can read them. Such a project needs `summary-only` or an exclusion rule.
- A larger card costs tokens in every turn of its scope; the guardrail bounds it.

`docs/04-snapshot-and-manifest.md` sections 6 and 7, `docs/07-maintainer-cli.md` sections 2.9 and 2.10 and `docs/12-operator-guide.md` section 4 hold the contract and the routine.
