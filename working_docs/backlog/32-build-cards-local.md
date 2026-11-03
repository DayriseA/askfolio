# 32 — `askfolio build --cards local`: staleness and provenance
**Status:** done
**Depends on:** 31
**Human required:** no (uses R5; no paid call)
**Size:** M
## Goal
A build uses locally written cards instead of calling a model. `askfolio build --cards local` takes each card it must write from its prepared `card.json`, runs the same checks against its own filtered set, renders it with the local provenance line, and records `cardSource: "local"`; it refuses a missing or stale local card for that project and never falls back to the API. The mode only names who writes the cards that must be written: current cards, whatever their writer, are kept.
## Governing documents
- `docs/07-maintainer-cli.md` §1.3, §2.5 (`--cards`, messages, output, `--json`), §3.11, §4
- `docs/04-snapshot-and-manifest.md` §6.3, §6.4, §6.6 (stage rule, writer in `cardKey`), §6.7 (staleness, rule 8)
- `docs/decisions/D21-card-writers-api-or-local-agent.md`
- `AGENTS.md` rules 8, 11, 13
- `00-spec-feedback.md` S95 (b), (f), (g), (h), (i), S69
## Scope
### In
- `--cards api|local` (default `api`); `--cards` with `--no-cards` is exit 2; `ASKFOLIO_LLM_API_KEY` becomes a lazy check (S95 (n)): `parseCliConfig(env, "build")` no longer requires it (it does today, `packages/shared/src/config.ts`), and the build checks it only when it reaches a card it must write through the API; that project then fails with `invalid_request` naming the variable (exit 2, last in the exit priority), the others build. With `local`, no provider instance is created.
- The stage rule of §6.6: `cardKey` recomputed for the recorded writer; in local mode, a project that needs a card takes its prepared card (`card_missing`, `card_stale` otherwise, exit 6, previous directory and lock entry kept); a current prepared card that differs from the recorded card is taken; a stale prepared card of a project that needs none is a note; `--force` with `local` needs a current prepared card for every selected project.
- Provenance: the local line in `CARD.md`, `cardSource: "local"` and `cardModel: "local-agent"` in `meta.json`, `lock.json` and the card record; output `card ✔ local (<version>)`; the `--json` fields `cards`, `cardSource` and `notes` of §2.5.
- Tests (mock model that fails the test if called in local mode): a local build of each tier; zero model calls; no `ASKFOLIO_LLM_API_KEY` needed, in local mode and for an `api` build that reuses every card; an `api` build that must write a card without the key fails that project with exit 2 and builds the others; each staleness input of §6.7 refused with its message; a missing card and an unprepared project; a default build after a local one keeps the local card (no call); `--cards local` keeps a current API card; a fixed `card.json` replaces the recorded card without `--force`; rule 8 for a `summary-only` local card (no file of it in `.askfolio/snapshot/` or `work/`, only `CARD.md` and `meta.json` in its directory); the snapshot validates with mixed writers.
- Live on the host, on a scratch workspace (see Notes), with no LLM key: the local build, a staleness refusal and a reuse.
### Out (explicitly deferred to which task)
- The API writer's inputs: 33. The operator guide: 34. The owner's real cards: 35.
## Deliverables
- `packages/cli/src/build/` changes, the CLI flag, tests, execution notes.
## Acceptance criteria
1. Every new test passes; lint, typecheck, test and build pass.
2. On the scratch workspace, with `ASKFOLIO_LLM_API_KEY` unset: `build --cards local` exit 0 with `card ✔ local (card-private@2)`; `CARD.md` line 3 is the local provenance line; after a title change, `build --cards local` exits 6 `card_stale` and the previous directory is unchanged; after the title is restored, `build --cards local` reuses the project.
3. With `ASKFOLIO_LLM_API_KEY` unset, a default `build` on the same workspace exits 0 and reuses the local card; with `ASKFOLIO_LLM_API_KEY=invalid` it does the same (a call would fail).
4. With `ASKFOLIO_LLM_API_KEY` unset, a default `build --force` fails that project with `invalid_request` naming the variable, exit 2, and makes no call.
## Verification
```bash
pnpm --filter @askfolio/cli test build card                                             # container
pnpm lint && pnpm typecheck && pnpm test && pnpm build                                 # container
pnpm install --frozen-lockfile && pnpm build                                           # on the host
unset ASKFOLIO_LLM_API_KEY; node packages/cli/dist/bin.js build --cards local --workspace "$SCRATCH"; echo "exit=$?"   # on the host
unset ASKFOLIO_LLM_API_KEY; node packages/cli/dist/bin.js build --workspace "$SCRATCH"; echo "exit=$?"                # on the host: 0, reused
ASKFOLIO_LLM_API_KEY=invalid node packages/cli/dist/bin.js build --workspace "$SCRATCH"; echo "exit=$?"                # on the host: 0, reused
unset ASKFOLIO_LLM_API_KEY; node packages/cli/dist/bin.js build --force --workspace "$SCRATCH"; echo "exit=$?"        # on the host: 2
```
## Notes for the implementer
- Frugality: no paid call. The live run uses a key that cannot work, so any unintended call fails loudly.
- Scratch workspace: a new directory with the owner's `askfolio.yaml` reduced to `repos-backup` (and its `scan.allow` entries) and `profile/`; run `card prepare repos-backup`, write a `card.json` there (task 31 could not write one in the owner workspace, where the permission system refused it, and recorded its passing rounds on a scratch copy), `card check`, then the steps above.
- The build checks a local card in the local context exactly as `card check` does (task 31 review): `checkCard` on the filtered set of the build's own `work/` (`docs/04` §6.7), `input.json` as `card prepare` writes it, the number check reading `input.json` plus every filtered file, and no collapsed tree; reuse `preparedStaleness` with the build's own `filesHash`, `parseCardJson` and the messages of `cards/local/prepared.ts`. Delete the scratch workspace afterwards. The owner's own snapshot is left for task 35.
## Execution notes

### What was done
- `@askfolio/shared`: `parseCliConfig(env, "build")` no longer requires `ASKFOLIO_LLM_API_KEY`; `CliConfig<"build">` has `llmApiKey: RedactedString | null` (`eval` still requires it). `cardLlmConfigOf` (`cards/llm.ts`) gives the card call's configuration, or `null` without a key; `CardLlmConfig` now requires a key.
- `packages/cli/src/cards/local/`: `checks.ts` (moved out of `check.ts`, no second implementation: the local validation context, now `localValidationContext`, and `checkLocalCard`, `checkCard` with `card check`'s safe messages); `take.ts` (`takeLocalCard`, `probeLocalCard`, `canonicalJson`) built on `readPrepared`, `preparedStaleness` with the build's own `filesKey` and `filesHash`, `preparedFilesHash`, `parseCardJson`, `readCardText` and the `card_missing`/`card_stale` messages of `prepared.ts`; `inputJsonText` (`prepared.ts`), written by `card prepare` and computed by the build from its own files stage for the number check.
- `build/orchestrate.ts`: `cardKey` recomputed for the writer `lock.json` records (`#cardKeyOf`, also in `isFresh`); with `--cards local` a card that must be written is taken from the prepared `card.json`, checked on the build's own `work/` set (`input.json` text plus every filtered file, no collapsed tree), rendered with the local provenance line, scanned, recorded with `cardSource: "local"`, `cardModel: "local-agent"` in `meta.json`, `lock.json` and the card record; a project whose card is current takes a current prepared card that differs from its record, and a stale one prints a note; the API writer checks the key when it reaches a card (`invalid_request`, exit 2, last in the priority) and creates the provider only then; output `card ✔ local (<version>)`; `--json` gains `cards`, per-project `cardSource` and `notes`.
- `commands/build.ts` and `main.ts`: `--cards api|local` (default `api`), exclusive with `--no-cards` (exit 2), checked before the environment; usage line updated.
- Docs: `docs/07` §2.5 bullet "Local cards" (decisions below), `docs/04` §6.7 one clause (the build compares after its pin step); `00-spec-feedback.md` S95 "Applied in task 32".
- Tests: `test/build/build-local.test.ts` (27, a card model injected that counts its creation and has no answer, so any call fails): a local build of each tier with provenance in `CARD.md` line 3, `meta.json`, `lock.json` and the record, `CARD.md` byte-equal to `CARD.preview.md`, rule 8 (only `CARD.md` and `meta.json` in the summary-only directory, its marker nowhere in `snapshot/` or `work/`, `work/` empty); the `--json` document; reuse by a default build without a key, with `ASKFOLIO_LLM_API_KEY=invalid`, `--cards local` and `--cards api`; `--cards local` keeps a current API card (and needs the card model of its key), then takes a differing prepared card; a fixed `card.json` replaces the recorded card without `--force`; mixed writers validate; `card_missing` (unprepared, no `card.json`); `card_stale` for the commit, tier, filters, limits, title, hints, overrides, owner name, card prompt and a modified `files/`, nothing written; the pin step first (a ref moved to another commit is stale, to a tag of the same commit is current); a title change after a local build (exit 6, directory and lock entry unchanged; restored, reused); the stale note; `--force --cards local`; `card_invalid` naming steps and fields, never the URL; the missing key (one project fails with exit 2, the others build; last in the priority after exit 5; `build --force`); usage errors. `build.test.ts` (the `--json` document), `llm.test.ts` (+1), `shared` `config.test.ts` (the build without a key).

### Decisions and feedback items
- S95 (b), (f), (g), (h), (i), (n) defaults applied; S69 unchanged except the `--json` fields of §2.5.
- Decision (`docs/07` §2.5 "Local cards"): the key of the recorded writer keeps the card model in an API card's key under `--cards local` (`ASKFOLIO_CARD_MODEL` is read, as §1.3 says); the build compares the prepared inputs after its own pin step, so a `ref` renamed to the prepared commit is current for the build while `card check` reports it stale until the pin is recorded; a current prepared `card.json` is compared with its record as the tier's schema parses it, in canonical JSON, and one that does not parse or fails the schema is taken and fails with `card_invalid` (a silent skip would hide the owner's fix); the stale note follows the project line, only when a `card.json` exists; the `card_invalid` message lists at most five steps and fields and no message text (`card check` lists every error); the missing-key message names the variable and both ways out; `notes` also holds the re-pin lines (`·` lines); a failed project's `cardSource` is that of its previous directory, else `null`.

### Deviations
- None from the task. The stale-input table of the build has no "ref in askfolio.yaml" row of `card check`'s: after the build's pin step the ref no longer differs, and a ref that moves the commit is reported as the commit (tested).

### Verification
- Container: `pnpm --filter @askfolio/cli test build card` 13 files, 355 tests; baseline lint, typecheck, build pass; tests shared 297, state 273, widget 219, cli 649 (621 before), service 815.
- Host (S02): `pnpm install --frozen-lockfile && pnpm build` pass; natively `vitest run test/build/build-local.test.ts test/cards/local test/cards/llm.test.ts` 4 files, 86 tests pass.
- Scratch workspace outside the repository (`%TEMP%\askfolio-t32-scratch`: the owner's `askfolio.yaml` reduced to `repos-backup`, which no `scan.allow` entry targets, and a copy of `profile/`; the owner workspace was only read), `.env` and `.env.backlog` loaded, `ASKFOLIO_LLM_API_KEY` unset: `card prepare repos-backup` exit 0 (`main → de02d844b6`, card-private@2, 27 files, 124.8 KiB); `card.json` written by the implementing agent from the prepared directory only; `card check` round 1 exit 6 (`number`: a module count not in the inputs), round 2 exit 0. Then: `build --cards local` exit 0, `repos-backup   files ✔ 27 files, 124.8 KiB   card ✔ local (card-private@2)`, line 3 ``> Card written by a local agent following the public prompt `card-private@2`. Tier: private.``, `cardSource` `local` and `cardModel` `local-agent` in `meta.json`, `lock.json` and the record, `CARD.md` byte-equal to `CARD.preview.md`; title changed: exit 6 `card_stale` (title changed) with the commands, the project directory and `lock.json` byte-identical; title restored: `build --cards local` exit 0, reused; default `build` without a key exit 0, reused; with `ASKFOLIO_LLM_API_KEY=invalid` exit 0, reused; default `build --force` without a key exit 2, `invalid_request` naming the variable, no provider created, the directory unchanged. Scratch workspace deleted. No paid model call in the whole task.
- No raw control byte in `docs/04` and `docs/07`; no container or background process left.

### Follow-ups
- Task 34: the operator guide states the local flow, the note, the missing-key message and the card model kept in an API card's key.
- Task 35: the owner's real cards; the owner must allow writing `card.json` under the owner workspace's `.askfolio/cards/<id>/` (task 31 follow-up).
- Task 35 (review): the owner's `lock.json` entries have no `cardSource` (they predate task 30) and read as `api`. At the current `main` of `hg-poc`, its scan fails with 24 findings, so task 35 keeps the locked pins (no `project update`) unless the owner decides otherwise, and handles the findings with the owner if it moves a pin.

### Review
The independent review approved with fixes (it reran the local flow on a scratch copy without a key, confirmed rules 8 and 13, and found the pin-step divergence acceptable); the supervisor accepted every finding, fixed in one commit:
1. Minor: `card check` fed the on-disk `input.json` to the number check while the build recomputes it, so an edited `input.json` could pass the check and fail the build. `card check` now computes it with `inputJsonText` from the prepared facts and files, as the build does (`Prepared.inputText` removed). New test: `"note": "4242"` added to `input.json` and `4242 widgets` in the card fail both.
2. Nit: `probeLocalCard` reads `card.json` before hashing the prepared `files/`, so a `--cards local` build hashes only directories that hold a card.
3. Nit: `CardLlmConfig` declares its own `llmApiKey: RedactedString` instead of borrowing `CliConfig<"eval">`.
4. Nit: `docs/07` §2.10 says that `card check` reports a renamed ref as stale where the build accepts it, pointing to §2.5.
5. Follow-up for task 35 recorded above (pins kept, `hg-poc` findings).
