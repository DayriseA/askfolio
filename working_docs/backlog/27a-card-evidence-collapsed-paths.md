# 27a — Card evidence paths from collapsed tree entries
**Status:** todo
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
