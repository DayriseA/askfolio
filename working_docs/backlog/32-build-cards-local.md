# 32 — `askfolio build --cards local`: staleness and provenance
**Status:** todo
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
