# 30 — Card schema, prompts and provenance
**Status:** done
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

### What was done
- `@askfolio/shared`: `CARD_SOURCES`, `CardSourceSchema`, `LOCAL_AGENT_CARD_MODEL` and `UNBUILT_CARD_MODEL` (moved from `packages/cli/src/lock-file.ts`) in `snapshot.ts`; `cardSource` in `LockProjectSchema` (default `api`) and `ProjectMetaSchema` (required, after `cardModel`; `local` requires `cardModel` `local-agent`, `none` requires `unbuilt`, as §3.1 states); `card-provenance.ts` with `cardProvenanceLine` and `provenanceModelId` (backticks and control characters as `?`); `validateSnapshot` rule 5 reads `CARD.md` (bounded, no link followed) and refuses a card whose line 1 is not an H1, whose line 2 is not empty, or whose line 3 is not the line its `meta.json` gives; the fixture records `cardSource: "api"` and renders the API line; `CARD_PROMPT_VERSIONS` at `@2`.
- `docs/04`: `cardSource` in the `LockProject` and `ProjectMeta` types and in the `meta.json` example of §3.2; the §2 and §3.1 prose shortened accordingly.
- `packages/cli`: `evidence` optional in `CardJsonSchema` (and so in its JSON Schema, still sent with `strictJsonSchema: false`), the evidence check and its resolution only when present; the three prompts at `version: 2` (both deliveries, the prepared directory and `askfolio card check <id>`, the `(N more entries)` entry of the task-33 tree bound so task 33 needs no prompt change, `evidence` optional, the untrusted-data rule extended for a local agent); prompt and JSON Schema hashes recorded for `@2` (the `@1` lines kept); `render.ts` and the `--no-cards` placeholder use the shared line; `CARD_API_INPUTS_VERSION` (1) in `cards/inputs.ts`; `computeCardKey` takes a `writer` (`api` with its model, or `local`) whose id `api:<model>:<version>` or `local` is the last input; the build writes `cardSource` to `meta.json`, `lock.json` and the card record (`api`; `none` with `unbuilt` for the placeholder; a card kept by `--no-cards` or a files-only rebuild keeps the recorded writer); a new pin records `none`; a card record without `cardSource` reads as `api`.
- Tests: schema without `evidence` per tier and present `evidence` still checked (also the JSON Schema `required` list); validator: the three documented lines read from `docs/04` §6.4 and compared with the renderer, each line validating, a disagreeing line with its message, another model, tier, version, the former review claim, a trailing space, no line, the H1 and blank-line rules, a `meta.json` without `cardSource`; lock entry without `cardSource` parses as `api`; the `cardModel` rule per writer; `cardKey` changes with the writer, the model and `CARD_API_INPUTS_VERSION` and not otherwise; the one-character edit without a bump fails for each prompt; the prompts state both deliveries; the build records `api` in `meta.json`, `lock.json`, the record and line 3, and `none` for the placeholder.

### Decisions and feedback items
- S95 (g), (h), (k) and S96 (c) defaults applied. S68, S69 and S92 unchanged (the collapsed-entry rule holds with optional `evidence`).
- Decision (`docs/04` §2): a pin that was never built records `cardSource` `none` with `cardModel` `unbuilt`.
- Decision (`docs/04` §6.4): the validator reads the provenance line as line 3 (line 1 the H1 title, line 2 empty); every writer of `CARD.md` gives that layout.
- `AGENTS.md` step 6: the prompts changed and were bumped; the eval is not run here but once in task 35 on the final cards (S95 (k)).

### Effect on existing cards and the owner workspace
- The bump changes `cardPromptVersion`, hence `cardKey`, of every project: the next build regenerates every card through the API. Lock entries and card records written before this task read as `api`, so they still parse. The owner's current snapshot (`@1` directories, no `cardSource`, the old line) fails the new validator until it is rebuilt; task 35 rebuilds it. The owner workspace was not touched; the production image is unchanged until task 35.

### Verification
- Container: `pnpm --filter @askfolio/shared test` 15 files, 296 tests; `pnpm --filter @askfolio/cli test cards build` 10 files, 274 tests. Baseline: lint, typecheck and build pass; tests shared 296, state 273, widget 219, cli 568, service 815.
- Host: `pnpm install --frozen-lockfile && pnpm build` pass. Scratch workspace (owner `askfolio.yaml` reduced to `repos-backup`, no allow entry targets it, `profile/`, no `.askfolio/`), then `build`: exit 0, `repos-backup   files ✔ 27 files, 124.8 KiB   card ✔ regenerated (card-private@2)`, one card call without repair; line 3: ``> Card generated by the model `deepseek/deepseek-v4.1-flash-1017` following the public prompt `card-private@2`. Tier: private.``; `meta.json`, `lock.json` and the record hold `cardSource: "api"`; the snapshot validates. Scratch workspace deleted.
- Cost of the live call: the CLI does not report usage; the message is 114,958 bytes (20 samples, 27 tree entries) plus the 5,269-byte prompt, about 30,000 to 40,000 input tokens, and an answer of about 3,000 tokens: at most about 0.05 USD at the pessimistic prices of `docs/10` §1, less at the model's actual price.
- No raw control byte in `docs/04` or the three prompts.

### Follow-ups
- Tasks 31 to 35. Task 32 computes `cardKey` for the recorded writer (the build still computes the API writer's key, the only writer before 32) and adds `cardSource` to the build `--json`.

### Review
The independent review approved; the supervisor accepted every finding, fixed in one commit:
1. Minor: `build --no-cards` kept a previous card whose line 3 disagreed with its `meta.json` (a card written before this task), which then failed rule 5; `#previousCard` now returns the placeholder in that case. New build test (fails without the fix). CLI 569 tests, shared 296.
2. Nits: `docs/04` §3.3 rule 5 names line 3 after an empty line 2, as §6.4 does; the illustrative `@1` of the `docs/04` §3.2 examples and the `docs/07` §2.5 output example are `@2`.
3. Follow-up, at the supervisor's request: the reuse path no longer keeps a directory whose `meta.json` fails the current schema (no `cardSource`) or whose `CARD.md` line 3 is not its provenance line; its card is due again (the API writer, or the placeholder under `--no-cards`) while its files stay reused (`stack` and `stats` read from that `meta.json`, a missing `cardSource` reading as `api`). So a pre-task-30 workspace always has a key-free way out: `build --no-cards`. Two build tests (`--no-cards` and a default build on pre-task-30 directories, both validating; both fail without the fix). CLI 571 tests.
