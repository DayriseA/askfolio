# 29 — Card writers: decision and specification
**Status:** done
**Depends on:** 28 (28a, 28c and 28d done; 28b, blocked on the owner's portfolio site, is not a prerequisite)
**Human required:** no
**Size:** M
## Goal
The rework of build-time cards (tasks 29 to 35) has a decision and a complete contract before any code changes. Chat-time behaviour stays as D4 has it. At build time, a card gets a second writer, a local agent the owner runs (for example Claude Code or Codex on a subscription), next to the API writer, which stays the default; both go through the same schema, checks and layout, and the card says which one wrote it. The API writer loses its build-time token economy. After this task, D21 records the decision, `docs/04` §6 and `docs/07` give the contract (commands, flags, `--json` shapes, exit codes, the prepared layout, provenance, staleness, the named limits), the roadmap lists the capabilities as V1.1, the spec items record every choice with its default, and tasks 30 to 35 are ready to execute. Specification only: no product code changes, no paid model call.
## Governing documents
- `AGENTS.md` (rules 2, 8, 11, 13, 16; "How to make a change" steps 2 and 6)
- `docs/02-architecture.md` glossary, §3.3, §3.6, §5.1, §10, §13
- `docs/04-snapshot-and-manifest.md` §2, §3, §4, §5.1, §6, §9.1
- `docs/07-maintainer-cli.md` (every section)
- `docs/decisions/D04-generated-cards-injected-when-relevant.md`, `docs/decisions/README.md`
- `docs/06-security-and-abuse.md` §10 (privacy notice), `docs/10-configuration-reference.md` §1 and §3, `docs/11-roadmap.md`
- `00-spec-feedback.md` S27, S68, S69, S92; the execution notes of tasks 10, 11, 27a and 27e
## Scope
### In
- `docs/decisions/D21-card-writers-api-or-local-agent.md`, amending D4 (status line of D4), and its row in the decisions index.
- `docs/02-architecture.md`, after D21: the glossary entry of Card, §3.3 commands, §3.6 provider row, §5.1 workspace layout (`cards/`), §10 flowchart and rules.
- `docs/04` §6 rewritten: the two writers, the API writer's inputs with named limits and the adaptive tree bound, the prompt versioning rule and `CARD_API_INPUTS_VERSION`, optional `evidence`, the checks of both writers, the provenance line, the rebuild key and the stage rule, the prepared layout under `.askfolio/cards/<id>/`, staleness, `summary-only` and rule 8, privacy. Also §2 and §3.1 (`cardSource`), §3.3 rule 5 (provenance line), §4 and §5.1 (prepared copy), §9.1 rule 3 (`cards/` never in the image).
- `docs/07`: `build --cards api|local`, `card prepare` (§2.9), `card check` (§2.10), `guide` (§2.11), `init` creating no agent instruction file, `project remove` deleting the prepared directory, the environment and files tables, the workflow of §3.11, troubleshooting rows, the new error codes.
- `docs/06` §10 and `docs/10` §3: the local writer's provider in the privacy notice; the variables the local path does not need.
- `docs/11`: a V1.1 section, marked outside the V1 checklist (unchanged), and a backlog row for an agentic API writer.
- `00-spec-feedback.md`: S95, S96, S97 with sub-questions and defaults; counts line.
- Task files 30 to 35, their README rows after 28e, and this task file.
### Out (explicitly deferred to which task)
- Code: shared schemas, prompts and provenance (30); `card prepare` and `card check` (31); `build --cards local` (32); the API writer's inputs (33).
- `docs/12-operator-guide.md`, its row in `docs/02` §13, the `AGENTS.md` pointer and `askfolio guide`: 34 (the guide does not exist before it).
- Two doc details that contract tests read and that must change with the code: the `card_missing` and `card_stale` codes in the `docs/07` §1.2 table (31, with `CLI_EXIT_CODES`), and `cardSource` in the `LockProject` and `ProjectMeta` types of `docs/04` §2 and §3.1 and in the `meta.json` example of §3.2 (30, with the schemas); until then the prose of §2 and §3.1 states the field.
## Deliverables
- D21, the decisions index, D4's status; `docs/02`, `docs/04`, `docs/06`, `docs/07`, `docs/10`, `docs/11`; S95 to S97; task files 29 to 35 and their README rows.
## Acceptance criteria
1. D21 exists, is indexed, and every `docs/02` change is covered by it (rule 16).
2. `docs/04` §6 and `docs/07` name every command, flag, file, field, error code, exit code and limit that tasks 30 to 35 implement, with values and reasons.
3. The V1 checklist of `docs/11` §1 is unchanged.
4. Tasks 30 to 35 exist in the format of the others, each with its frugality rule for paid calls; their rows follow 28e with the dependencies given by the owner.
5. No product code changes; no paid model call; lint and the tests that read the docs pass; no raw control byte in the edited files.
## Verification
```bash
pnpm lint                                                                       # container
pnpm --filter @askfolio/shared test && pnpm --filter @askfolio/cli test          # container: the contract tests read docs/04, docs/07, docs/10
git diff --name-only dev -- packages deploy examples scripts                     # host: empty
```
## Notes for the implementer
- Docs describe the design as it will be; no revision history in `docs/`.
## Execution notes

### What was done
- `docs/decisions/D21-card-writers-api-or-local-agent.md` (amends D4; D4's status line says so), indexed in `docs/decisions/README.md`.
- `docs/02`: glossary (Card), §3.3 (`card prepare|check`, `guide`), §3.6 (provider row), §5.1 (`cards/`), §10 (flowchart node, the rebuild trigger of an API-written card, the two writers, `summary-only` files reaching only the card writer, the provenance line).
- `docs/04`: §6 rewritten (intro on the two writers; §6.1 the API writer's inputs with the limits table, the tree bound and the reasoning for the budgets; §6.2 both deliveries, the bump rule and `CARD_API_INPUTS_VERSION`; §6.3 optional `evidence`, the common checks, the API call limits, the local writer's every-error reporting and number inputs; §6.4 the three provenance lines and their shared renderer; §6.5 the local review; §6.6 the writer in `cardKey` and the stage rule; §6.7 the prepared layout, `input.json`, `prepare.json`, the agent's contract, staleness, `summary-only` and rule 8, privacy); §2 and §3.1 `cardSource` (in prose), §3.3 rule 5, §4 and §5.1, §9.1 rule 3.
- `docs/07`: synopsis, `--cards` and its messages, output and `--json` of `build` (§2.5); `card prepare` (§2.9), `card check` (§2.10, the `--json` document, steps, the iteration loop), `guide` (§2.11); `init` creates no agent instruction file (§2.1); `project remove` deletes the prepared directory; §1.1 to §1.4; workflow §3.11; three troubleshooting rows.
- `docs/06` §10 (privacy notice names the local writer's provider), `docs/10` §3 (variables the local path does not need), `docs/11` (new §2 V1.1 outside the V1 checklist, which is unchanged; backlog row for an agentic API writer; Backlog and Rejected renumbered §3 and §4, which nothing cites).
- `00-spec-feedback.md`: S95 (local writer, (a) to (m)), S96 (API writer, (a) to (e)), S97 (operator guide, (a) to (e)); counts line.
- Backlog: task files 30 to 35, rows 29 to 35 after 28e, the README intro (task 35 needs the owner's go-ahead) and step 1 (a row marked deferred, such as 28e, is skipped).

### Decisions and feedback items
- Fixed names: `askfolio card prepare (<id>... | --all)`, `askfolio card check (<id>... | --all)`, `askfolio build --cards api|local` (default `api`, exclusive with `--no-cards`), `askfolio guide` (S95 (a), S97 (e)).
- Staleness (S95 (f)): refuse with `card_stale`, never fall back to the API; a local card is stale exactly when the API writer would regenerate the card.
- The writer is the last input of `cardKey`; `--cards` only names the writer of the cards that must be written (S95 (g)).
- Prompts go to `@2` in task 30 (optional `evidence` is a schema change, and both deliveries change the text); the `AGENTS.md` step-6 eval runs once, in task 35 (S95 (k)).
- Values and reasons of the API limits: `docs/04` §6.1 and §6.3, S96 (a).

### Deviations
- Two doc details wait for the code because contract tests read them: the `card_missing` and `card_stale` codes in the `docs/07` §1.2 table (stated below it, moved into it by task 31 with `CLI_EXIT_CODES`), and `cardSource` in the `LockProject` and `ProjectMeta` types and the `meta.json` example of `docs/04` §2, §3.1 and §3.2 (stated in prose, added by task 30 with the schemas). A first attempt that put `cardSource` in the two types failed `snapshot-schemas.test.ts` (field names compared with the schemas) and was moved to prose.
- The `AGENTS.md` pointer to `docs/12` is not added: the guide does not exist before task 34, which adds both.

### Verification
- Container: `pnpm lint` passes; `pnpm --filter @askfolio/shared test` 15 files, 279 tests and `pnpm --filter @askfolio/cli test` 28 files, 555 tests pass (they read `docs/04`, `docs/07` and `docs/10`). Service, state and widget tests read none of the edited sections (`docs/06` §7 only, unchanged).
- No product code changed (`git diff --name-only dev -- packages deploy examples scripts` empty); no paid model call; no raw control byte in the 18 edited or new files.

### Follow-ups
- Tasks 30 to 35.

### Review
The independent review approved with fixes; the supervisor accepted every finding, fixed in one commit:
1. Major: both provenance lines drop "and reviewed by the owner" (nothing records a review, and visitors read the line, rule 13); the API line keeps the model id the CLI called. `docs/04` §6.4, S95 (h); task 30 moves `render.ts` and `fixture.ts` to the new lines.
2. Minor: `ASKFOLIO_LLM_API_KEY` is required only when `build` writes a card through the API, or for `eval`; a project that needs such a card without the key fails with exit 2, the others build. `docs/07` §1.3, §2.5, §3.1, §3.11, `docs/10` §3, S95 (n); task 32 makes the check lazy and tests it.
3. Minor: `card check` does not take the workspace lock but refuses with `workspace_busy` (exit 12) while it is held. `docs/07` §1.2, §2.10, `docs/04` §6.7, S95 (j), task 31.
4. Minor: the context budget assumes about 3 bytes per token; `CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES` goes from 256 to 176 KiB so the worst case stays at or under about 110,000 tokens (about 108,000 for `summary-only`, 105,000 for `public` and `private`); a call costs at most about 0.17 USD, a card with its repair under 0.40 USD. `docs/04` §6.1, S96 (a), task 33.
5. Nits: the number-check inputs of the two writers stated as different; the staleness wording (the local `cardKey` has no model id or inputs version) and the check-time `cardKey` of a never-built project; the canonical JSON comparison; README intro lists tasks 29 to 34 as running without a human.
