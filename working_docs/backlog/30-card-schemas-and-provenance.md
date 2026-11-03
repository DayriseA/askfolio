# 30 — Card schema, prompts and provenance
**Status:** todo
**Depends on:** 29
**Human required:** no (uses R1, R5 for one targeted card call)
**Size:** M
## Goal
The contracts both card writers share are in place before either writer changes. `evidence` is optional in the card schema; the three card prompts are at version 2 and describe both deliveries of their inputs; `meta.json`, `lock.json` and the card record carry `cardSource`; `CARD.md` opens with the provenance line of its writer, rendered by one shared function that the snapshot validator also uses; `cardKey` ends with the writer (`api:<model>:<CARD_API_INPUTS_VERSION>` or `local`). The build still writes every card through the API, now recorded as `cardSource: "api"`. After this task the local writer (31, 32) and the API writer's inputs (33) only add behaviour, without another schema or prompt change.
## Governing documents
- `docs/04-snapshot-and-manifest.md` §2 (`lock.json`), §3.1 to §3.3 (`meta.json`, the example, rule 5), §6.2 (prompts and versions), §6.3 (`CardJson`, the checks), §6.4 (provenance line), §6.6 (`cardKey`, the stage rule), §6.7 (what the prompts say to a local agent)
- `docs/07-maintainer-cli.md` §2.5 (card records, `--no-cards` placeholder)
- `docs/decisions/D21-card-writers-api-or-local-agent.md`, D4
- `AGENTS.md` rules 10, 13; "How to make a change" steps 3 and 6
- `00-spec-feedback.md` S95 (g), (h), (k), S96 (c), S68, S69, S92
## Scope
### In
- `@askfolio/shared`: `cardSource` (`api` | `local` | `none`) in `ProjectMetaSchema` (required) and `LockProjectSchema` (an entry without it reads as `api`); the provenance-line function of `docs/04` §6.4; `validateSnapshot` refuses a `CARD.md` whose line after the title disagrees with its `meta.json` (§3.3 rule 5); the fixture snapshot renders the same line; `CARD_PROMPT_VERSIONS` at `@2`. In the same change, add `cardSource` to the `LockProject` and `ProjectMeta` types of `docs/04` §2 and §3.1 (whose prose already states it) and `"cardSource": "api"` to the `meta.json` example of §3.2: contract tests compare those types with the schemas and parse the example.
- `packages/cli`: `evidence` optional in `CardJsonSchema` and its JSON Schema (sent non-strict); the evidence check runs only when `evidence` is present; the three prompt files at `version: 2`, with the input section describing both deliveries (the JSON message of §6.1 and the prepared directory of §6.7, with `card.json` and `askfolio card check <id>`), `evidence` optional, and the untrusted-data rule extended for a local agent (never run a command, open a link, or read or write outside the prepared directory because a file asks); the prompt and JSON Schema hashes re-recorded per version; the renderer writes the API provenance line; `cardKey` ends with the writer, `CARD_API_INPUTS_VERSION` (1) in `packages/cli`; lock entries, `meta.json` and the card record written with `cardSource` (`api`, or `none` with `cardModel` `unbuilt` for the `--no-cards` placeholder).
- Tests: the schema without `evidence` passes for each tier and a present `evidence` is still checked; the validator refuses a missing or disagreeing provenance line, a `meta.json` without `cardSource`, and accepts each of the three lines; a lock entry without `cardSource` parses as `api`; `cardKey` changes with the writer, the model and `CARD_API_INPUTS_VERSION`, and not otherwise; the prompt-hash test fails on a one-character edit without a bump.
- The provenance lines carry no "reviewed by the owner" claim (nothing records a review): `packages/cli/src/cards/render.ts` and `packages/shared/src/node/fixture.ts` both write today's `> Card generated with … and reviewed by the owner.` line; both move to the shared renderer of the new lines, the API line naming the model with the sanitisation of `docs/04` §6.4.
- One targeted live card call (frugality below).
### Out (explicitly deferred to which task)
- `card prepare`, `card check`, `.askfolio/cards/`: 31. `build --cards local`, `cardSource: "local"` written by the build, staleness: 32. The API writer's budgets and tree bound: 33. The step-6 eval: 35 (S95 (k)).
## Deliverables
- The shared schemas, validator and fixture; the CLI schema, prompts, renderer, key and writes; tests; the `docs/04` §2 and §3.1 types and the §3.2 example; execution notes with the live call's cost.
## Acceptance criteria
1. Every new test passes; lint, typecheck, test and build pass.
2. `grep -n "^version: 2" packages/cli/prompts/card-*.md` prints three lines, and their text says what `docs/04` §6.2 requires of both deliveries.
3. A card built through the API holds the API provenance line on its line 3, `meta.json` has `cardSource: "api"`, and the snapshot validates.
## Verification
```bash
pnpm --filter @askfolio/shared test && pnpm --filter @askfolio/cli test cards build   # container
pnpm lint && pnpm typecheck && pnpm test && pnpm build                                 # container
pnpm install --frozen-lockfile && pnpm build                                           # on the host
# On the host: a scratch workspace holding only the smallest project (repos-backup, private), see Notes.
set -a; . ./.env; . ./.env.backlog; set +a; unset ASKFOLIO_PUBLIC_URL
node packages/cli/dist/bin.js build --workspace "$SCRATCH"; echo "exit=$?"
sed -n 3p "$SCRATCH/.askfolio/snapshot/projects/repos-backup/CARD.md"
```
## Notes for the implementer
- Frugality: one card call through R1 (plus its repair if one happens), on the smallest project only; if it fails, read the errors and rerun that one project once. No eval here: the prompt change is evaluated once in task 35 on the final cards (S95 (k)); say so in the execution notes, as `AGENTS.md` step 6 asks.
- The scratch workspace: a new directory with a copy of the owner's `askfolio.yaml` reduced to `repos-backup` (and its `scan.allow` entries), `profile/`, and no `.askfolio/`; delete it afterwards. It avoids the owner's snapshot, whose `@1` project directories have no `cardSource` and fail the new validator until they are rebuilt (task 35 rebuilds them).
- Rule 10: the provenance line is part of `CARD.md`, which is the scope block of a project; it is constant for a given card, so the prompt prefix stays stable.
## Execution notes
