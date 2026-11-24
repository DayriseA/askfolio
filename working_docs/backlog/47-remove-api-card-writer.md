# 47 — Remove the API card writer
**Status:** todo
**Depends on:** 35
**Human required:** no
**Size:** L
## Goal
A card has one writer: a local agent the owner runs from the directory `askfolio card prepare` prepares (D23, the owner's decision of 2026-11-24). The CLI no longer calls a model to write a card, and nothing that existed only for the API writer remains: no code, no setting, no limit, no test, no sentence in a document.

D23 gives the reasons. The fact behind the "no compatibility path" part, checked on 2026-11-24: the owner's production (snapshot `20261106T134500Z` on `redacted-fly-app`) and the owner workspace hold six cards, all with `cardSource: "local"`; no API-written card exists anywhere, and the owner is the only user.

After this task the specification and the code say the same thing, and the baseline passes. The owner's cards are stale under the new prompt version until task 48 refreshes them; production keeps running its current image untouched.
## Governing documents
- `docs/decisions/D23-cards-written-by-a-local-agent-only.md`, D21, D4, `docs/decisions/README.md`
- `AGENTS.md` (rules 2, 8, 11, 13, 16; "How to make a change" steps 2, 3 and 6)
- `docs/02-architecture.md` glossary, §3.3, §3.6, §5.1, §10
- `docs/04-snapshot-and-manifest.md` §2, §3, §6 (all of it), §9.1
- `docs/07-maintainer-cli.md` §1.2, §1.3, §2.5, §2.7, §2.9, §2.10, §3.11, the troubleshooting table
- `docs/06-security-and-abuse.md` §10; `docs/10-configuration-reference.md` §1 and §3; `docs/11-roadmap.md`; `docs/12-operator-guide.md`
- `00-spec-feedback.md` S100 (the choices of this task, with their defaults), S95, S96; the execution notes of tasks 29 to 35
## Scope
### In
- **Specification, in the same change as the code** (the contract tests of `shared` and `cli` read `docs/04`, `docs/07` and `docs/10`, so a document cannot move ahead of the code it describes; task 29 met this):
  - `docs/02`: the glossary entry of Card, §3.3, the provider row of §3.6, the flowchart node and the rules of §10. Covered by D23 (rule 16).
  - `docs/04` §6 rewritten for one writer: §6.1 (the API writer's inputs) goes; §6.2, §6.3, §6.4, §6.5, §6.6 lose their API parts; §6.7 becomes the way a card is written, not an alternative. §2, §3.1, §3.2 and §3.3 follow the schema (`cardSource`, S100 (b)).
  - `docs/07`: the `build` synopsis and `--cards` (S100 (a)), its output and `--json` shapes, the environment table (`ASKFOLIO_CARD_MODEL`, when `ASKFOLIO_LLM_*` is needed), `eval`'s grader model (S100 (e)), the error codes, §3.11, the troubleshooting rows.
  - `docs/06` §10 (the privacy notice names the provider of the owner's agent, no card call to the configured provider), `docs/10` (the variable and the `CARD_*` limits), `docs/11` (the V1.1 items reworded to what stays, the "Agentic API card writer" row moved from the backlog table to the rejected ideas with D23's reason, the V1 checklist line on card generation and the LLM provider), `docs/12` (one writer: §4.5 goes, the "without a local agent" paragraph goes, the frugality and error rows; one sentence saying the agent may be run without interaction).
- **Shared** (`packages/shared`, changed before the code that uses it): `cardSource` and the fields that go with it in `snapshot.ts` and `card-provenance.ts`; `ASKFOLIO_CARD_MODEL` out of `config.ts`; the `CARD_*` limits of the API writer out of `limits.ts` (tree, README and sample sizes and budgets, the call's timeout, backoff and output tokens); the fixture of `node/fixture.ts`; their tests.
- **CLI** (`packages/cli`): `cards/llm.ts`, `cards/samples.ts` and the message assembly of `cards/inputs.ts` go (what `card prepare` and `card check` still use stays); `cards/card-key.ts` loses the writer (S100 (c)); `cards/index.ts`, `cards/render.ts`, `build/orchestrate.ts`, `build/card-record.ts`, `build/meta.ts`, `commands/build.ts`, `lock-file.ts`, `main.ts`, `errors.ts` follow; `eval/grader.ts` takes its model from `--model` or `ASKFOLIO_LLM_MODEL` (S100 (e)). The file list is a starting point, not a proof: search.
- **Card prompts** (`packages/cli/prompts/card-public.md`, `card-private.md`, `card-summary-only.md`): the "As one message" delivery goes and the Input section describes the prepared directory only; version `3`; the hash test of `packages/cli` gets the new hashes. No rule and no schema field changes.
- **Tests**: those of the removed code go (`cards/llm.test.ts`, `cards/samples.test.ts`, the API cases of `cards/generate.test.ts`, `inputs.test.ts` and `build`, `golden/input-message.json.golden`); a test proves that `askfolio build` makes no model call and needs no `ASKFOLIO_LLM_*` variable, and one that a snapshot or a `lock.json` naming `api` is refused (S100 (f)).
- `README.md`, `deploy/.env.example`, `examples/`, `scripts/`: every mention of the API writer or its variable.
- `00-spec-feedback.md`: S96 marked superseded by D23 where it describes the API writer; S100 with the default applied for each sub-question.
### Out (explicitly deferred to which task)
- The owner's six cards under the new prompt version, the evaluation run of `AGENTS.md` step 6 and the production push: 48.
- Any new input for the card writer (for example what the owner wrote in a repository whose scaffold came from a school): not decided, no task yet.
- The runtime agent, its prompt and its three tools: untouched.
## Deliverables
- The documents, schemas, code, prompts and tests above, as one change in which lint, type check, tests and build pass.
- Execution notes: what was searched and removed, the default applied for each S100 sub-question, the lines of code and the number of tests removed, anything kept on purpose with its reason.
## Acceptance criteria
1. `askfolio build` writes no card through a model: it takes each card it must write from `.askfolio/cards/<id>/card.json`, refuses a missing or stale one (`card_missing`, `card_stale`), and runs with every `ASKFOLIO_LLM_*` variable unset.
2. `ASKFOLIO_CARD_MODEL`, `CARD_API_INPUTS_VERSION` and the API writer's `CARD_*` limits exist nowhere in `packages/`, `docs/`, `deploy/` or `README.md`.
3. `api` is not a value of `cardSource`; the snapshot validator and the `lock.json` reader refuse it.
4. The three card prompts are at version 3 and describe one delivery; they change nothing else.
5. No document describes the API writer, `--cards api` or an agentic API writer as current or planned; `docs/11` lists the agentic API writer among the rejected ideas.
6. Every `docs/02` change is covered by D23. D21 and D4 are not edited beyond D21's status line, already set.
7. No paid model call; the owner workspace, the local Docker stack and production are untouched.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
git grep -n -E 'ASKFOLIO_CARD_MODEL|CARD_API_INPUTS_VERSION|CARD_SAMPLE_|CARD_TREE_|CARD_README_|CARD_LLM_' -- packages docs deploy README.md examples scripts   # prints nothing
git grep -n -i -E 'API writer|--cards|written through the API|agentic API' -- docs packages README.md   # only D21, D23 and the rejected-ideas row of docs/11
git grep -n -E '"api"' -- packages/shared/src packages/cli/src   # no card writer among the hits
```
## Notes for the implementer
- **Frugality.** No paid call: nothing here calls a model, and the evaluation after the prompt change is task 48's.
- **Order.** Shared schemas first, then the CLI, then the prompts; the documents in the same commits as the code their contract tests compare them with.
- **Search, do not trust the file lists.** The map made when the task was written: the API writer is named in `docs/04` (26 lines), `docs/07` (21), `docs/12` (13), `docs/11` (5), `docs/02` (2), `docs/10` (2).
- **Records are history.** D21 keeps its text (`docs/decisions/README.md`); past execution notes and answered spec items stay as written.
- **`askfolio guide`** prints `docs/12`, `docs/13` and `docs/14` copied by the build: rebuild before checking its output.
- **May be split off as 47a** if the session runs out: removing `cardModel` from the snapshot and lock schemas (S100 (b)), which touches fixtures across `shared`, `cli` and `service`.
## Execution notes
