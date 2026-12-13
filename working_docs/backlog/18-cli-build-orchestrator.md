# 18 — CLI build: helpers out of the orchestrator, one check of a kept directory

**Status:** todo
**Depends on:** 17 (and 08, which removed the reconstruction of scan records)
**Human required:** no
**Size:** M-L

Read `00-overview.md` first.

## Goal

`packages/cli/src/build/orchestrate.ts` is the largest file of the repository and holds five things: step
helpers that the card commands import from it, error message builders, the checks of a directory the build
keeps, the per-project build, and the run. Take out what does not belong to orchestration, and write once
the rules that are written several times. Messages, exit codes and `--json` documents do not change.

## What is there

- **The card commands depend on the build orchestrator.** `src/cards/` (the prepare and check commands)
  imports `pinStep`, `pinNoteLine`, `scanOrFail`, `scanOwnerNotes`, `usedEntries`, `asCliError`,
  `mostSevere` and the `BuildServices` type from `orchestrate.ts`. `Builder.scan` and `Builder.scanNotes`
  only forward to free functions.
- **The checks of a kept directory are written twice.** The reuse branch of `#project` and `retained` (for
  projects not selected) both run: the intact check, `#keptCardFits` (size and terms), `#keptFiles`, the
  notes scan, `#keptCard`. `retained` adds the checks of `meta.json` and of the provenance line, and the
  terms check of a card that is kept although it is no longer fresh. Both answer one question: is this kept
  directory still acceptable under the current configuration?
- **Small rules restated.**
  - The provenance test of line 3 of a card, three times in `orchestrate.ts`.
  - The detection of a placeholder card: `isPlaceholder` in `orchestrate.ts`, and an inline
    `startsWith("> Card pending:")` in `src/push/preconditions.ts`.
  - "Use the card record only when its `cardKey` is the lock's": in `src/build/manifest.ts` and twice in
    `orchestrate.ts`.
  - The format of a line of `index.md`: `indexLine` in `src/build/index-md.ts` writes it, and `projectLine`
    in `src/push/preconditions.ts` rebuilds its prefix and suffix to find it.
  - Whether a directory is intact is decided four ways (`sameTree`, the `checkIntact` closure, a bare
    `treeHash` in `#previousCard`, `directoryHash` in `preconditions.ts`), each with its own handling of an
    error. The comments justify each difference, but a reader has to learn four rules.

## Governing documents

- `docs/04-snapshot-and-manifest.md` sections 5.4 and 6.6 (what the build keeps and when it rebuilds)
- `docs/07-maintainer-cli.md` sections 2.5 and 2.6
- `AGENTS.md` rules 3, 4 and 8

## Scope

### In

- **Move the step helpers to the module of their concept:** `pinStep` and `pinNoteLine` to `src/pin.ts`;
  the scan steps (`scanOrFail`, `scanFailure`, `recheckOrFail`, `scanOwnerNotes`, `usedEntries`, the scan of
  the profile through a temporary copy) to a module of `src/scan/`; `asCliError`, `mostSevere` and the exit
  priority to `src/errors.ts`. The card commands then import nothing from `orchestrate.ts`.
- **One check of a kept directory.** A single function that takes the project, its lock entry and whether
  the project is selected and fresh, runs the common sequence, and returns the scans or throws the combined
  error. The checks specific to a project that is not selected stay, inside it or around it.
- **One definition of each restated rule:** the provenance test, the placeholder test (used by push too),
  "the card record is current", and the line format of `index.md` (push derives what it searches from
  `index-md.ts`).
- **Fewer ways to decide that a directory is intact.** Reduce the four to what the differences really
  require; where two must stay, name them for what distinguishes them.

### Out

- Splitting `#project` into steps, or the file by size: not retained. If the moves above leave an obvious
  seam, say so in the execution notes; do not cut along it.
- The double hashing of the snapshot at push, the two code paths that create the bare git cache, the three
  child-process wrappers: left.
- The filter lists, `encoding.ts`, `notebook.ts`, `generated.ts`, `stack.ts`, the scan allowlist: they match
  `docs/04` as written.

## Acceptance criteria

1. `rg "from \"\.\./\.\./build/orchestrate|from \"\.\./build/orchestrate" packages/cli/src/cards` finds
   nothing: the card commands do not import the orchestrator.
2. The sequence of checks of a kept directory exists once. No check was removed: for a reused project and
   for a project not selected, the same conditions are refused with the same messages as before, including
   a kept card that holds a forbidden term while no longer fresh.
3. `isPlaceholder`, the provenance test and the `index.md` line format each have one definition, used by
   build and push.
4. The build, recorded-scans and push tests pass without edit of an expected string (import paths aside).
5. A `summary-only` project's files still never reach `snapshot/` or stay in `work/` after a build (rule 8),
   asserted by the existing sweep.
6. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- Order: the moves first (no logic changes, one commit), then the restated rules, then the kept-directory
  check, which is the only step that reorganises logic.
- `packages/cli/test/contract.test.ts` holds source-tree invariants: run it after the moves.
- Line numbers of the audit no longer apply after tasks 01, 04 and 08: locate by symbol.

## Execution notes
