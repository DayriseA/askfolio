# 31 — `askfolio card prepare` and `askfolio card check`
**Status:** done
**Depends on:** 30
**Human required:** no (uses R5; no paid call)
**Size:** L
## Goal
A local agent can write a card from a safe copy of a project and know, deterministically, whether it passes. `askfolio card prepare <id>` fetches, filters and scans the project exactly as `build` does and writes `.askfolio/cards/<id>/` (instructions, JSON Schema, inputs, filtered copy, `prepare.json`); `askfolio card check <id> --json` runs the build's checks on the agent's `card.json`, staleness included, and lists every error with its step and field, so the agent can fix and rerun until it passes.
## Governing documents
- `docs/07-maintainer-cli.md` §1.1 to §1.4, §2.4 (`project remove`), §2.9, §2.10, §3.11, §4
- `docs/04-snapshot-and-manifest.md` §4, §5, §6.1 (`project` and `facts`, README lookup), §6.3 (the checks), §6.6 (`cardKey`), §6.7 (layout, `input.json`, `prepare.json`, staleness, rule 8)
- `docs/decisions/D21-card-writers-api-or-local-agent.md`
- `AGENTS.md` rules 8, 11, 13; S02 (Windows)
- `00-spec-feedback.md` S95 (a), (c) to (f), (i), (j), (l), S66, S67, S68
## Scope
### In
- `card prepare (<id>... | --all)`: the pin step, fetch, files stage and scan of `build` (reused, not reimplemented), in `work/`, under the workspace lock; the atomic replacement of `.askfolio/cards/<id>/` with `instructions.md`, `card.schema.json`, `input.json`, `files/`, `prepare.json`; `card.json` moved to `previous-card.json`; human and `--json` output and exit codes of §2.9.
- `card check (<id>... | --all)`: staleness against the current `askfolio.yaml`, `lock.json`, prompt version and the prepared `files/`; the checks of §6.3 in their every-error mode (after the schema), with the inputs of the number check being `input.json` and the filtered files; the render and the scan of the rendered card; `check.json` and `CARD.preview.md`; it does not take the workspace lock and refuses with `workspace_busy` (exit 12) while `.busy` is held; human and `--json` output and exit codes of §2.10.
- `card_missing` and `card_stale` in `CLI_EXIT_CODES` (exit 6) and, in the same change, in the third column of the `docs/07` §1.2 table (the contract test reads it); `parseCliConfig` for `card` reads no `ASKFOLIO_LLM_*`; `project remove` deletes `.askfolio/cards/<id>/`.
- Tests (local fixture repositories, no network, no model): the layout and bytes of a prepared directory for each tier (`instructions.md` equal to the prompt file, `input.json` golden, `files/` equal to the snapshot's `files/` for public and private, `prepare.json` fields); a scan finding fails prepare with exit 5 and keeps the previous directory; prepare never touches `.askfolio/snapshot/`; rule 8: after preparing a `summary-only` project, no file of it under `.askfolio/snapshot/`; check: missing, stale (each input of §6.7 named), invalid JSON, schema errors (and nothing else reported), several errors of several steps in one run, a scan finding with its suggested allow entry, a rendered-card finding with exit 5, a passing card with its preview; `card check` refuses with exit 12 while another command holds the workspace lock, and two `card check` processes on different cards run at the same time; `--json` documents parse against the shapes of §2.9 and §2.10.
- Windows host (S02): the new test files natively.
- Live on the owner workspace (no paid call): `card prepare --all`; then the implementing agent writes `card.json` for the smallest project (`repos-backup`) by following its `instructions.md` and reading only the prepared directory, and iterates with `card check repos-backup --json` until it passes. Record the rounds and the errors met: they show whether the messages are actionable.
### Out (explicitly deferred to which task)
- `build --cards local`: 32. The API writer's inputs: 33. The operator guide: 34.
## Deliverables
- `packages/cli/src/commands/card-prepare.ts`, `card-check.ts` (or a `cards/local/` module), the CLI wiring, tests, the `docs/07` §1.2 table row, execution notes with the live rounds.
## Acceptance criteria
1. Every new test passes; lint, typecheck, test and build pass, in the container and, for the new tests, natively on Windows.
2. On the owner workspace, `card prepare --all` exits 0 and `.askfolio/snapshot/` is byte-identical before and after (tree hash).
3. `card check repos-backup --json` ends with `"passed": true` after the recorded rounds, and `CARD.preview.md` exists.
## Verification
```bash
pnpm --filter @askfolio/cli test card                                                   # container
pnpm lint && pnpm typecheck && pnpm test && pnpm build                                 # container
pnpm install --frozen-lockfile && pnpm build                                           # on the host
pnpm --filter @askfolio/cli exec vitest run test/cards/local                           # on the host (S02)
node packages/cli/dist/bin.js card prepare --all --workspace "$BACKLOG_OWNER_WORKSPACE"; echo "exit=$?"   # on the host
node packages/cli/dist/bin.js card check repos-backup --json --workspace "$BACKLOG_OWNER_WORKSPACE"; echo "exit=$?"   # on the host
```
## Notes for the implementer
- Frugality: no paid call at all. `card prepare` and `card check` never call a model; the card written for the live check is the implementing agent's own work, not an `ASKFOLIO_LLM_*` call.
- Reuse `runFilesStage`, `scanTarget`, the validator and the renderer; the every-error mode is a reporting mode of the same checks, not a second implementation.
## Execution notes

### What was done
- `packages/cli/src/cards/local/`: `prepared.ts` (layout, `prepare.json` schema, `input.json` read-back, staleness naming the first changed input, the `card_missing` and `card_stale` messages of `docs/07` §2.5, `card.json` parsing, the selection of `<id>... | --all`), `prepare.ts` (`runPrepare`), `check.ts` (`runCheck`); `commands/card.ts` and the dispatcher entries `card prepare` and `card check` (a variadic `<id>...`).
- Reuse, no second implementation: `pinStep` (step 1 of `build`, moved out of the builder), `runFilesStage`, `scanOrFail` (the builder's scan-and-report, moved out), `mostSevere` (the build's exit priority), `messageProject`, `messageFacts`, `readmePathOf` and `urlSourcesOf` (extracted from the API writer's input assembly and validation context), `computeCardKey` with the writer `local`, `ownerInputsSha256` (same normalisation as `cardKey`), `renderCard`, `scanTarget`, `cardResponseJsonSchema`. `sameSource` moved to `pin.ts`.
- The validator: `checkCard` runs the same steps and reports every error of every step after the schema (structured `{ step, field, message, match? }`, plus `injection-phrase` warnings); `validateCard` (API writer) still stops at the first failing step, lazily, and its repair strings are unchanged (`<field>: <message>`), so no prompt version moves.
- `card check`: staleness, JSON, `checkCard` with the local inputs (the prepared `files/` as the filtered set, `input.json` plus every file for the number check, no collapsed tree), then render with the local provenance line and the card scan of the rendered card (no report written); `check.json` and `CARD.preview.md`; no lock, `refuseWhileBusy` (new in `workspace.ts`) at the start and before writing.
- `card_missing`, `card_stale` in `CLI_EXIT_CODES` and in the `docs/07` §1.2 table (the paragraph below it reworded); `"card"` in `CLI_COMMANDS` of `@askfolio/shared`, reading only `ASKFOLIO_ENV` and `ASKFOLIO_LOG_LEVEL`; `project remove` deletes `.askfolio/cards/<id>/` (and a leftover `<id>.previous`); `cardsDir` in `WorkspacePaths`.
- Docs: `docs/07` §1.2 (table), §2.9 and §2.10 (Decisions below), `docs/04` §6.7 (staleness details); `00-spec-feedback.md` S95 "Applied in task 31".
- Tests: `test/cards/local/prepare.test.ts` (15), `check.test.ts` (29), fixture with an excluded directory, a `.env` holding a fake key and two private-key files; golden `test/cards/golden/prepared-input.json.golden`; `validate.test.ts` +3 (every-error mode equals the API mode on pass or fail, first-step errors identical, its running time); `shared` `config.test.ts` +1.

### Decisions and feedback items
- S95 (a), (c) to (f), (i), (j), (l) defaults applied; S66, S67, S68 unchanged (the stages, the scan and the checks are the build's own).
- Decision (`docs/07` §2.9): a moved pin is written to `lock.json` only for a project that prepared, and `lock.json` is not rewritten when no pin moved; `previous-card.json` only when this run found a `card.json`; replacement through `.askfolio/cards/<id>.previous`, restored or deleted by the next prepare; a failed project has `dir`, `fileCount`, `bytes` `null`.
- Decision (`docs/04` §6.7): the check-time `cardKey` uses the tree hash of the prepared `files/`, never the lock's `filesHash` (changed by the review, below); a directory without a parsable `prepare.json` or `input.json` is not prepared; a `files/` holding a link counts as modified; the pin (ref, source, commit) is named first.
- Decision (`docs/07` §2.10): a non-JSON `card.json` is one `json` error naming line and column, never quoting the text (it may hold a secret); a UTF-8 byte order mark is ignored (an agent on Windows may write one); the rendered card is scanned only once the card's own scan passed, so one match is reported once; `card-scan` errors name `CARD.md` and the line; a scanner failure on the rendered card is a `card-scan` error (exit 5); `check.json` only in a prepared directory; a card that does not pass loses an older `CARD.preview.md`.
- Every-error mode: the first full test run timed out the 512 KiB adversarial-line test when `validateCard` also ran every step (the scan of 262,144 lines); `validateCard` was made lazy again, and `checkCard` got its own running-time test with a wider bound (about 2 s alone for its slowest line).

### Verification
- Container: `pnpm --filter @askfolio/cli test card` 9 files, 250 tests; baseline lint, typecheck, build pass; tests shared 297, state 273, widget 219, cli 618 (571 before), service 815.
- Host (S02): `pnpm install --frozen-lockfile && pnpm build` pass; `vitest run test/cards/local` natively: 2 files, 44 tests pass; `test/cards/validate.test.ts` and `test/contract.test.ts` natively: 72 pass.
- Owner workspace, no model call: `card prepare --all` exit 0, `checkout-surge` (card-public@2, 773 files, 7.4 MiB), `repos-backup` (card-private@2, 27 files, 124.8 KiB), `hg-poc` (card-summary-only@2, 783 files, 4.8 MiB); `.askfolio/snapshot/` tree hash `29111c0c…f42c` before and after; `askfolio.yaml`, `lock.json` and `.askfolio/reports/` byte-identical before and after; `work/` empty, `.busy` released; `instructions.md` byte-equal to `prompts/card-private.md`.
- `card check repos-backup --json`, round 0 (no `card.json` yet): exit 6, `card_missing` with the `docs/07` §2.5 message.

### Live rounds (acceptance criterion 3), on a scratch copy
- Why a scratch copy: the permission system refused the write of `card.json` under the owner workspace's `.askfolio/cards/repos-backup/`, and no workaround was attempted. By supervisor decision, the rounds ran on a scratch workspace outside the repository, holding only a copy of the owner's `askfolio.yaml` and `profile/`, with no `.askfolio/`. The owner workspace's `.askfolio/` was not touched except by `card prepare --all` and check round 0 above: they wrote the three prepared directories and `repos-backup/check.json` (`card_missing`). The scratch copy was deleted afterwards.
- `card prepare repos-backup` in the scratch copy: pinned `main → de02d844b6`, `card-private@2, 27 files, 124.8 KiB`, with the same commit and `filesHash` (`43dd43d8…1931`) as the owner workspace's preparation. The fetch used the host git credentials. No model call.
- The card was written by the implementing agent as the local agent. It read only the prepared directory: `instructions.md`, `input.json`, the README, the specification and the modules under `files/`.
- Round 1: exit 6, `card_invalid`, 2 errors: `url` `links[0].url` (a repository URL the agent assumed, which appears in neither the README, a manifest nor `card.links`), and `evidence` `evidence[3].paths[1]` (`src/reposaver/safety.py`, not a path of the filtered tree). Both messages name the field and the cause; fix: remove the link, and keep `src/reposaver/extract.py` as the evidence.
- Round 2: exit 0, `"passed": true`. `CARD.preview.md` was written; its line 3 is the local provenance line (`> Card written by a local agent following the public prompt `card-private@2`. Tier: private.`). No `snapshot/` was created.
- Two rounds; the errors pointed at what to fix, with nothing to interpret.

### Follow-ups
- Tasks 34 and 35: the real local-card flow writes `card.json` under the owner workspace's `.askfolio/cards/<id>/`. The permission system blocked that write here, so the owner must allow it for the operator guide's flow (34) and for the acceptance run (35). The supervisor is raising this with the owner.
- Task 32: reuse `preparedStaleness` (with the build's own `filesHash`), `parseCardJson`, `checkCard` and the messages of `cards/local/prepared.ts`.

### Review
The independent review approved with fixes: hostile repositories (symlinks out of the tree, `.env`, private keys, `..` names) leaked nothing, and the locking and parallel checks held. The supervisor accepted every finding, fixed in one commit:
1. Minor: a `url` error quoted the whole URL, so a token in a query reached `check.json`, stdout and stderr. Messages now show a URL by scheme, host and path only (`urlForMessage`: no user information, query or fragment), and `card check` never quotes a text of a field that matched a scan rule (`[not shown: the field matches a scan rule]`; the `scan` error alone shows the match). The API writer's repair message template is unchanged and only the quoted URL is shorter, so no prompt version moves. New test with `?token=sk-proj-…`, user information and a fragment: the full value appears in no output and not in `check.json`.
2. Minor: the lock-`filesHash` branch of the staleness is gone; `card check` always uses the prepared tree hash, so a CLI upgrade whose filters give other files at the same `filesKey` no longer reports a false stale card. The three contract cases (never built, built at the same commit, prepared after `project update`) still pass; new test with a lock `filesHash` of another build. `docs/04` §6.7 and S95 updated.
3. Nit: the every-error running-time test checks one field of a 128 KiB line, under the 5 s bound of the other one (0.8 s in the whole suite).
4. Nit: `pinStep` returns its note; `build` and `card prepare` print it once the outcome is known, `(pinned)` or `(not recorded: the project failed)`. New prepare test (a ref moved to a tag holding a fake key: exit 5, the line says not recorded, `lock.json` byte-identical). `docs/07` §2.5 Pins.
5. Nit: task 32's notes say that the build checks a local card in the local context (`input.json` plus every file, no collapsed tree), as `card check` does, and no longer refer to a `card.json` in the owner workspace.
- After the fixes, in the container: lint passes; CLI 30 files, 621 tests.
