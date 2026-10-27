# 27a — Card evidence paths from collapsed tree entries
**Status:** done
**Depends on:** 27
**Human required:** no (uses R1, R5)
**Size:** S
## Goal
A card is not refused because its evidence cites a directory the way the card input shows it. Above 400 paths, the card input writes every directory at depth 4 or more as one tree entry `a/b/c/d/ (N files)` (`docs/04` §6.1 item 3, S68). The card prompts ask for evidence "paths of `tree`", and `docs/04` §6.3 asks that "every `evidence.paths` entry exists in the tree", but the validator (`packages/cli/src/cards/validate.ts`) accepts only file paths and directory paths, so an entry copied with its ` (N files)` annotation fails. In task 27, one of three forced builds of the public project `checkout-surge` (773 files) failed with exit 6 `card_invalid`: eight evidence paths such as `apps/api/src/queue/ (3 files)`, kept by the repair attempt. The rerun passed. After this task, such an entry is accepted and written to the card as the directory path, and forced builds of a large public project pass.
## Governing documents
- `docs/04-snapshot-and-manifest.md` §6.1 (input message, tree collapse), §6.3 (validation order, evidence check, repair), §6.4 (card layout)
- `docs/07-maintainer-cli.md` §2.5 (build, exit 6)
- `00-spec-feedback.md` S68 (tree collapse and evidence path rules), S91
## Scope
### In
- The evidence check accepts a path that is exactly a collapsed entry of the tree sent to the model (the directory, its `/` and the annotation as written), and normalises it to the directory path before rendering. Anything else keeps the current rule. Record it as "Decision (this document):" in `docs/04` §6.3 and in S68.
- Optional, weighed and recorded in the spec item: the collapsed entry's format (for example a separate count field) or a prompt sentence; a card prompt change bumps its version (`card-public@2`), triggers card regeneration for every project of that tier and needs the owner's review of the new cards, so prefer the validator fix.
- Tests: an evidence path copied from a collapsed entry passes and is rendered as the directory; a made-up annotation (`dir/ (99 files)` for a directory that is not collapsed, or a wrong count) and a path not in the tree still fail; the repair message is unchanged for the other failures.
- Live (host, R1, owner workspace): `askfolio build --project checkout-surge --force` five times, all exit 0; then `askfolio push --target local:$PWD/snapshot` shows only `checkout-surge` `changed`.
### Out (explicitly deferred to which task)
- Other card checks and the card prompts' content: unchanged.
- Production: 28.
## Deliverables
- `packages/cli/src/cards/validate.ts` (and the renderer if the normalisation lives there), tests, `docs/04` §6.3, S68.
## Acceptance criteria
1. The new tests pass; every existing card test passes.
2. Five forced builds of `checkout-surge` exit 0; the build report names no `card_invalid`.
## Verification
```bash
pnpm --filter @askfolio/cli test cards                                                    # container
pnpm build                                                                     # container
pnpm install --frozen-lockfile && pnpm build                                     # on the host (its own node_modules)
set -a; . ./.env; . ./.env.backlog; set +a; unset ASKFOLIO_PUBLIC_URL                               # on the host
for i in 1 2 3 4 5; do node packages/cli/dist/bin.js build --project checkout-surge --force --workspace "$BACKLOG_OWNER_WORKSPACE" > /dev/null 2>&1; echo "exit=$?"; done   # on the host
pnpm lint && pnpm typecheck && pnpm test                                       # container
```
## Notes for the implementer
- Task 27 diagnosis: `e2e-27-build-2.txt` in the owner workspace's `.askfolio/reports/` lists the eight refused paths; all are directories at depth 4 under `apps/`, each followed by ` (N files)`.
## Execution notes

### What was done
- `packages/cli/src/cards/inputs.ts`: `collapseTree` returns the tree entries and a map of every collapsed entry, as written (`a/b/c/d/ (N files)`), to its directory (`a/b/c/d/`); `cardTree` is its `entries`, so the message bytes are unchanged. `CardInputs.collapsed` carries the map.
- `packages/cli/src/cards/validate.ts`: `CardValidationContext.collapsed` (set by `generateCard` from the inputs). The evidence step resolves each path: a file or directory of the filtered set stays as written (current rule); otherwise a path that is exactly a collapsed entry of the tree sent in this call passes and the validated card holds the directory; anything else fails with the unchanged error. The card record `.askfolio/reports/<id>.card.json` therefore holds `dir/`; `CARD.md` never renders `evidence` (`docs/04` §6.4).
- Tests (mock model only): `validate.test.ts` collapses a project of more than 400 paths and checks the map, accepts copied entries for public and summary-only and keeps the directory, refuses a wrong count, a wrong noun, an annotation on a directory that is not collapsed or on a file, a `./` prefix, a missing `/`, a doubled space, a path not in the tree, and any annotation below the threshold. `generate.test.ts` runs `generateCard` on a 413-file project for the three tiers (one call, directory kept, prompt `@1`, nothing in `CARD.md`) and checks that a wrong count fails the evidence step with the exact usual repair message, then `card_invalid`.
- Docs: `docs/04` §6.1 (pointer) and §6.3 ("Decision (this document):" paragraph); S68 extended; new S92 with (a) to (f).

### Decisions and feedback items
- S92 defaults applied: (a) validator fix, not a tree-format or prompt change; (b) exact entry only, count included; (c) the card keeps the directory; (d) no prompt, schema, sample heuristic or repair-message change, so every card prompt stays at version 1, `cardPromptVersion` and `cardKey` are unchanged and no card is rebuilt by this change (no `askfolio eval` needed, `AGENTS.md` step 6); (e) the same for every tier, summary-only schema rules unchanged, rule 8 unaffected; (f) the file and directory rule is tried first. S68 respected and extended.
- The supervisor's first direction (normalise when `dir/` is a real directory) was narrowed to the exact entry of this call, as the task file asks, so a made-up count still fails.

### Deviations
- The live push: the repository-root target `local:$PWD/snapshot` was last pushed on 2026-10-22, before task 27, whose pushes went to a short-path clone's target (S91 (c)), now deleted. A real push to `local:$PWD/snapshot` (exit 0) therefore showed all three projects `changed`; `push --dry-run` against task 27's target `local:C:\Users\dayri\AppData\Local\Temp\af27\snapshot` showed `changed checkout-surge (dirHash 6c81… ≠ 75aa…)`, `unchanged repos-backup`, `unchanged hg-poc`, nothing written.

### Verification
- Container: `pnpm --filter @askfolio/cli test cards` 7 files, 190 tests passed; `pnpm build` passes. Baseline lint (biome, dependency check), typecheck, test (shared 279, state 273, widget 197, cli 551, service 769) and build: all pass.
- Host (after `pnpm install --frozen-lockfile && pnpm build`, R1 from `.env`): five `build --project checkout-surge --force`, all exit 0, `card ✔ regenerated (card-public@1)`, no `card_invalid`; the card records hold 18 to 30 evidence paths each, none annotated, 4 to 11 of them directories at depth 4 (the collapsed directories). `askfolio build` on the whole workspace: exit 0, the three projects `reused`, 0 cards changed. Outputs kept in the owner workspace as `.askfolio/reports/e2e-27a-*.txt`.
- No container or background process left running; nothing deployed.

### Follow-ups
- None.

### Review
The independent review approved with fixes (one minor, one nit), both fixed in one commit: row 41 of `acceptance/roadmap-evidence.md` is `met` with this task's five forced builds as evidence (counts 65 `met`, 3 `partial`); `validate.test.ts` also refuses a well-formed collapsed entry of another tree (`apps/web/src/other/ (2 files)`). After the fixes: container `pnpm --filter @askfolio/cli test` 28 files, 552 tests passed; lint passes.
