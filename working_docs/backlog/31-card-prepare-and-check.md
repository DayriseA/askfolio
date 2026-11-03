# 31 — `askfolio card prepare` and `askfolio card check`
**Status:** in-progress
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
