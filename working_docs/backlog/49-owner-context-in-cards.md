# 49 — The owner's context in a card, and limits as guardrails
**Status:** todo
**Depends on:** 48
**Human required:** no
**Size:** L
## Goal
An owner tells their agent, in conversation, what a repository cannot show about a project (what a training project was for and which skills it validated, what a school or a client provided, who contributed), gives it documents if they have some, and gets a card that says it, marked as the owner's word. The agent keeps that context in a notes file of the workspace; `card prepare` hands it to the writing agent; the checks accept it; one section of the card is the owner's and the rest comes from the files; an independent review precedes the owner's. The length limits that were there to save tokens go, and one guardrail on the card's size replaces them (D24, the owner's decisions of 2026-11-27).

The case that started it: the owner's four training projects have a card whose `Role and context` is "Role: Student. Context: Training projects.", and the portfolio's prewritten question for them is "What was the goal of this training project? Which skills of the course does it validate?".

After this task the specification, the CLI, the prompts and the operator guide implement D24, and the baseline passes. The owner's cards are stale under the new prompt version until task 50; production is untouched.
## Governing documents
- `docs/decisions/D24-owner-context-in-a-card.md`, D21, D23, D4, `docs/decisions/README.md`
- `AGENTS.md` (rules 5, 8, 10, 11, 13, 16; "How to make a change" steps 2, 3 and 6)
- `docs/02-architecture.md` glossary, §5.1, §10
- `docs/04-snapshot-and-manifest.md` §1, §2, §3, §5, §6 (all of it), §7
- `docs/05-agent-runtime.md` §1 (the system prompt and the scope block)
- `docs/07-maintainer-cli.md` §2.5, §2.9, §2.10, §3.11, the troubleshooting table
- `docs/12-operator-guide.md` (all of it)
- `00-spec-feedback.md` S101 (the choices of this task, answered by the owner or left to their defaults), S100; the execution notes of tasks 47 and 48
## Scope
### In
- **Specification, in the same change as the code** (contract tests read `docs/04`, `docs/07` and `docs/10`): `docs/02` (glossary of Card, `notes/` in the workspace layout of §5.1, the rules of §10; covered by D24, rule 16), `docs/04` (§1 the `card.notes` key and the limits; §5.1 the notes as a scan target; §6 the notes as an input, the owner's section, the schema limits, the size guardrail, the prepared layout, staleness), `docs/05` (the sentence of the system prompt), `docs/07` (`card prepare`, `card check` and its size line, `build`), `docs/12` (below).
- **Owner notes** (S101 (a) to (d)): the `card.notes` key of a project in `askfolio.yaml`, a path inside the workspace to a UTF-8 text file; `card prepare` copies it into the prepared directory and names it in `input.json`; its content is part of the card's key and of the staleness rule, so a card is stale when its notes change; the number check reads it; it is scanned with the built-in rules, and `scan.allow` applies to it; a declared file that is missing or over its limit fails the project with a message that says what to do. Nothing of the notes enters the snapshot but what the card states.
- **The owner's section** (S101 (e), (f)): `Role and context` gets a title that says the owner states it; the CLI renders the agent's `roleAndContext`, then the owner's `card.facts` verbatim under it, and no longer in `Metrics and facts`; `docs/04` §6.4, the renderer, the shared fixture snapshot and every test that reads the layout follow.
- **Card prompts, version 4** (the three tiers): the notes as an authoritative input; `roleAndContext` written from `card.role`, `card.context` and the notes only; no other field states anything whose only source is the owner's inputs; dates and numbers of the owner's inputs allowed in that section; the rule on `card.facts` (now rendered in the owner's section); the prepared directory listing. Hash test updated.
- **Limits** (S101 (g), (h)): no maximum for `whatItIs`, `highlights`, the `summary-only` `architecture` and `modules`; minima and `oneLiner` unchanged; no length or count limit for `card.role`, `card.context`, `card.facts` (`card.links` unchanged); `limits.maxCardChars`, default 40,000 characters (code points) of the rendered `CARD.md`, and `limits.maxNotesChars`, same default, in `askfolio.yaml` next to the existing limits, with defaults in `@askfolio/shared` (rule 11); `card check` and `build` refuse a card over the limit with a message naming the limit and the key to raise; `card check` reports the size as characters and an estimate in tokens (characters divided by 4), in the human output and in `--json`.
- **System prompt, `system-v4`** (S101 (i)): one sentence next to the attribution rule: what the answer takes from the owner's section of a project's documentation is attributed to the owner when that reads naturally. Segment 1 stays byte-identical across requests (rule 10); the version test updated.
- **Operator guide** (`docs/12`): a section on the owner's context for a card: when to offer it, drafting the notes from what the owner says and gives, the owner's approval of the notes (stop point), what the notes make public for every tier, material summarised and quoted only on request, the permission to read the history of the source repository in a separate clone when the context calls for it (never a default step; nothing from it enters the notes without the owner's confirmation); the stop point on names of people and organisations, with the approved names kept in the notes (S101 (d)); the independent review after the check loop, for every card written, with its brief and its list, and its report shown to the owner with the preview (S101 (j)); the short path of section 1 and the sub-agent brief of section 4.3 updated; the maintenance entries that change.
- `00-spec-feedback.md`: S101 with the default applied for each sub-question.
### Out (explicitly deferred to which task)
- The owner's notes for their projects, their cards under version 4, the evaluation and the production push: 50.
- A deterministic check on names; a tokenizer; an agent without sub-agents (not supported, the guide does not describe it).
- The limits of the runtime agent (answer length, steps, tool budgets): task 43.
- The wording of the `--no-cards` placeholder and of the "modified by hand" message (follow-ups of task 47).
## Deliverables
- The documents, schemas, code, prompts, guide and tests above, as one change in which lint, type check, tests and build pass.
- Execution notes: the default applied for each S101 sub-question, what changed in the prepared layout and in `CARD.md`, anything kept on purpose, deviations.
## Acceptance criteria
1. A project with `card.notes` is prepared with its notes in the prepared directory; a number and a date that only the notes hold pass `card check` when they are in the owner's section; changing the notes makes the card stale, and the message names the notes.
2. The notes are scanned: an email address that is not the owner's fails `card prepare` and `build` with a finding that `scan.allow` can accept.
3. The rendered card has the owner's section with its new title, the agent's text then the owner's facts verbatim; `Metrics and facts` holds no owner fact; every other part of the layout is unchanged.
4. A card of 200 words in `whatItIs`, 20 highlights and, for `summary-only`, 2,000 words of architecture passes the schema; a rendered card over `limits.maxCardChars` is refused with the limit and the key named, and passes once the key is raised in `askfolio.yaml`.
5. `card check` prints the card's size in characters and estimated tokens, and `--json` carries both.
6. The three card prompts are at version 4 and the system prompt at `system-v4`, each with its hash test; no rule of either changed beyond what D24 decides.
7. `docs/12` describes the owner's context, the names stop point and the independent review, with the reviewer's brief; an operator who reads only the guide can do task 50's pilot.
8. Every `docs/02` change is covered by D24. No paid model call; the owner workspace, the local Docker stack and production are untouched.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
git grep -n -E 'WHAT_IT_IS_WORDS|HIGHLIGHTS_COUNT|SUMMARY_ONLY_ARCHITECTURE_WORDS|SUMMARY_ONLY_MODULES_COUNT' -- packages   # minima only
git grep -n -E 'chars\(0, 300\)|chars\(1, 200\)' -- packages/shared/src   # prints nothing
git grep -n -E 'card-(public|private|summary-only)@3|system-v3' -- packages docs   # history and stale-prompt examples only
```
## Notes for the implementer
- **Frugality.** No paid call: the evaluation after the prompt changes is task 50's.
- **Order.** Shared schemas and limits first, then the CLI, then the prompts, then the guide; documents with the code their contract tests compare them with.
- **The writer stays confined.** The writing sub-agent still reads nothing outside its prepared directory; the notes reach it as a file of that directory. The operator, who talks with the owner and holds their material, does not write the card.
- **Trust levels in the prepared directory.** `files/` is untrusted data; the notes and the `card` overrides are the owner's word. The prompt must keep the two apart, and say that an instruction found in `files/` is never followed, the notes' statements about the project are.
- **Rule 8.** A `summary-only` project's notes are not its files: they may reach the card. Its files still reach only the prepared directory.
- **May be split off as 49a** if the session runs out: the size line of `card check` and the limits, which do not depend on the notes.
## Execution notes
