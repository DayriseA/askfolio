# 18 — CLI build: helpers out of the orchestrator, one check of a kept directory

**Status:** done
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

### Stage 1: the moves

The claims of "What is there" about the step helpers were confirmed in the code: `src/cards/card-prepare.ts`
imported `asCliError`, `BuildServices`, `mostSevere`, `pinNoteLine`, `pinStep`, `scanOrFail`,
`scanOwnerNotes` and `usedEntries` from `build/orchestrate.ts`, and `src/cards/card-check.ts` imported
`BuildServices` and `mostSevere`; `Builder.scan` and `Builder.scanNotes` only forwarded to `scanOrFail` and
`scanOwnerNotes`. No earlier task had moved any of them.

Moved, bodies and doc comments unchanged (checked byte for byte against the removed text):

| What | From | To | Why there |
|---|---|---|---|
| `pinStep`, `pinNoteLine` | `build/orchestrate.ts` | `src/pin.ts` | the pin of a project; `pinStep` is built on `pinProject`, `sameSource`, `shortCommit` of that module |
| `scannedLabel`, `scanFailure`, `scanOrFail`, `recheckOrFail`, `usedEntries`, `scanOwnerNotes`, `scanFileOf` | `build/orchestrate.ts` | `src/scan/steps.ts` (new) | the scan as a step of a command: a scan that fails with `secrets_found`, the re-check of a recorded scan, the scans through a temporary copy |
| `asCliError`, `EXIT_PRIORITY`, `priority`, `mostSevere` | `build/orchestrate.ts` | `src/errors.ts` | the errors and exit codes of the CLI; `priority` reads `CLI_EXIT_CODES` |

- `Builder.scan` and `Builder.scanNotes` are removed; their six callers call `scanOrFail(this.#input.paths, …,
  this.#scan)` and `scanOwnerNotes(this.#input.paths, …, this.#scan, …)`, the forwarders' own bodies.
- The scan of the profile through a temporary copy, which was inline in `Builder.profile`, is the function
  `scanProfile` of `src/scan/steps.ts`, with the same statements (`scanFileOf`, the temporary directory, the
  write, `scanOrFail` with target `profile`, the removal in `finally`); `Builder.profile` still reads the
  profile once and passes the same bytes to the scan and to the copy. `scanFileOf` is now computed after the
  read instead of before; it is a pure path computation.
- Two declarations gained `export` because they are now used across modules: `recheckOrFail` (by the kept
  checks of `orchestrate.ts`) and `priority` (by `alongTermError` in `orchestrate.ts`).
- `BuildServices` stays in `orchestrate.ts`: it is the build's injection point, also used by `main.ts`,
  `commands/build.ts` and `commands/card.ts`. The card modules took only `Pick<BuildServices,
  "scannerRunner">`, which they now state as `{ readonly scannerRunner?: ScannerRunner }` (the same type).
- Header comments updated: `src/errors.ts` (names `mostSevere`), `src/pin.ts` (names `pinStep` and its two
  commands); `src/scan/steps.ts` has its own.
- The only test edit is the import path of `scanOwnerNotes` in `test/cards/notes-review.test.ts`.
- Acceptance criterion 1 holds: `rg 'from "\.\./\.\./build/orchestrate|from "\.\./build/orchestrate'
  packages/cli/src/cards` finds nothing.

Follow-ups noticed, not done:

- `src/scan/steps.ts` imports `CARD_FILE` from `build/meta.ts` for `recheckOrFail`, while `scan/allowlist.ts`
  defines `CARD_PATH` with the same value `"CARD.md"`, and `scannedLabel` writes `CARD.md` literally: one
  constant would do.
- `priority`, now exported from `src/errors.ts`, would read better as `exitPriority`.

### Stage 2: the logic

Checked against the code first: the reuse branch of `#project` and `retained` ran the same tail (the
kept card's size and terms, then `alongTermError` over `#keptFiles`, the notes scan, `#keptCard`), but
`retained` runs no unconditional intact check: its tree hash is computed only to choose between
`metaUnreadable`/`outdatedProvenance` and `modifiedByHand`. That stays so: an intact check added to
`retained` would be a new refusal. The provenance test was written three times, the placeholder test twice,
"the card record is current" three times (once in `manifest.ts`, twice in `orchestrate.ts`), the line format
of `index.md` twice, and "intact" four ways, as the task says.

- **One check of a kept directory:** `Builder.#keptChecks(project, entry, fresh, kept): Promise<LockScans>`,
  with `kept: KeptCard | null` (`markdown`, `shown`, `indexInputs`). It runs, in the order of both former
  copies: the card (fresh: `#keptCardFits`, size then terms; not fresh: the terms only, against `shown`, for
  a non-placeholder card of a project that declares terms), then `alongTermError` over `#keptFiles`, the
  notes scan (fresh only), `#keptCard`.
  - The reuse branch passes `fresh = true` whatever its keys (under `--no-cards` a project is reused with a
    card key that is no longer current): the former copy measured the card and scanned the notes
    unconditionally. It passes its `CARD.md` read with `readFile`, `shown = project`,
    and the languages of `readProjectMeta(dir)`; `checkIntact()` stays before the call.
  - `retained` passes `isFresh(...)`, its card (regular file only, else `null`), `shown = meta.meta` and the
    languages of that `meta.json`; around the call stay the early return, the notes' usability (`#notesOf`,
    first, as before), the `meta.json` check and the provenance check with their intact checks.
  - Left as they were: the kept card over new files and the previous card under `--no-cards` run
    `#keptCardFits` and `#keptCard` only (their files are scanned or re-checked elsewhere in `#project`); they
    are not the same sequence.
- **One definition of each restated rule:**
  - `holdsProvenanceLine(card, provenance)` and `isPlaceholderCard(card)` in
    `packages/shared/src/card-provenance.ts`, beside `cardProvenanceLine`, which renders the line they read.
    Callers: `provenanceCurrent`, `retained`, `#previousCard` (provenance); `#keptCardFits`, `#keptChecks` and
    push's check 7 (placeholder).
  - `currentCard(record, cardKey)` in `src/build/card-record.ts`: `indexEntries` in `manifest.ts`, `#project`
    (`indexCard`, which now also answers "the record is current" for `needCard` and `cardDue`) and
    `retained`.
  - `indexLineStart(entry)` and `indexLineEnd(id)` in `src/build/index-md.ts`: `indexLine` writes the line
    with them (byte for byte the same text), and push's `projectLine` searches with them.
- **Intact:** one function, `isIntact(dir, dirHash, unreadable)` in `src/build/manifest.ts`, beside
  `projectDir`. A missing directory is not intact; `dirHash` `null` matches no directory; a directory that
  cannot be hashed is `"not intact"` or `"throw"`, as the caller says. `sameTree`, the body of the
  `checkIntact` closure, the bare `treeHash` of `#previousCard` and `directoryHash` of push are gone.
  - `"not intact"` (any error is `false`, refused as modified by hand): `checkIntact` and `retained`, as
    `sameTree` did.
  - `"throw"` (only absence is `false`): `#previousCard`, which keeps its `existsSync` and `dirHash === null`
    early returns before the call, and push check 5, as `directoryHash` did (it hashes even when `dirHash`
    is `null`, as before, so an unreadable directory still throws there).
  - The `checkIntact` closure stays as the memo of the check within one project build.
  - Not one of the four, left: `#project` compares the copied `files/` with `filesHash` (a bare `treeHash`,
    an error propagates), and hashes `work/` to record `dirHash`.
- **Differences of behaviour, none observable:**
  - `checkIntact` no longer tests `existsSync(dir)` and `dirHash !== null` before hashing: a missing
    directory makes `treeHash` throw, and any error is `false` there; `null` equals no hash. Same outcome,
    one more hash attempt in those cases.
  - `#previousCard`: a directory that vanishes between `existsSync` and the hash is now "not intact" (the
    placeholder) instead of an error; reachable only by a concurrent deletion.
  - `#keptChecks` calls `#notesOf` again; both callers already called it, so it cannot throw there.
- No test file was edited in this stage; the build, recorded-scans, card and push tests pass unchanged.
- No obvious seam to cut along was left by the moves in `#project`; none was cut.

Left as it is: `provenanceProblem` of `packages/shared/src/node/validate-snapshot.ts` compares line 3 of a
card with the expected line on its own. It reports which of the three opening lines is wrong and quotes
what it found, from one split of the card: `holdsProvenanceLine` answers yes or no and would not shorten it.
