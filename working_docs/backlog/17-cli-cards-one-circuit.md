# 17 — CLI cards: one evaluation circuit, one validator, plain names

**Status:** todo
**Depends on:** 12
**Human required:** no
**Size:** M-L

Read `00-overview.md` first.

## Goal

A local agent is the only card writer; the writer that called a model through the API was removed before
the first release. Its shape is still visible in the card code: a validator and an adapter that translates
its output, two copies of the sequence that evaluates a prepared card, and names that set "local" apart
from nothing. Give the cards one circuit and names that say what the files do. Messages, exit codes and
`--json` documents do not change.

## What is there

- **Two copies of one sequence.** `card check` (`packages/cli/src/cards/local/check.ts`, `Checker.card`)
  and the build's card take (`src/cards/local/take.ts`, `takeLocalCard` with `staleness` and
  `currentPrepared`) run the same steps in the same order: read the prepared directory, staleness, read and
  parse `card.json`, the "is a JSON object" test, the checks, render, size, forbidden terms. Each step is
  shared; the sequence is written twice. They differ in what they do with the outcome: `check` collects
  every error and adds the card scan; `take` stops at the first failing stage with a summarised message.
- **A validator and its adapter.** `src/cards/validate.ts` was shared by the two writers;
  `src/cards/local/checks.ts` adapts it to `card check` and is now its only production caller. The adapter
  mostly translates: two sets of names for the same steps with a mapping table (`no-code`, `urls`,
  `numbers` against the documented `code`, `url`, `number`); a scan message the validator builds and the
  adapter throws away and rebuilds; masking split between the two files; step closures evaluated lazily
  with a memoised scan, whose step name the caller drops.
- **Names.** The directory `src/cards/local/`; `Local` in `checkLocalCard`, `localValidationContext`,
  `takeLocalCard`, `probeLocalCard`, `LocalCardInput`, `LocalProbe`; file pairs that differ by one letter
  and do different jobs (`check.ts` is the command, `checks.ts` the validation context; `prepare.ts` is the
  command, `prepared.ts` the model of the prepared directory). `prepared.ts` also holds `parseJsonText`,
  which the eval code imports.

## Governing documents

- `docs/07-maintainer-cli.md` sections 2.5 (build), 2.9 and 2.10 (card commands: steps, messages, masking)
- `docs/04-snapshot-and-manifest.md` section 6 (cards, staleness, the size and "no code" rules)
- decision D06; `AGENTS.md` rules 8 and 13

## Scope

### In

- **One evaluation of a prepared card.** A function that runs the sequence once and returns the outcome
  (status, errors, warnings, the card, its rendering, its size). `card check` maps it to its entry; the
  build's take maps it to its error and message.
- **One validator.** Merge `validate.ts` and `local/checks.ts` into one module that produces the errors
  `card check` reports, with the documented step names and the scan message of `docs/07` section 2.10, all
  masking in one place, and a plain list of step results. Keep the units the validator's tests exercise
  (`codeProblems`, `extractUrls`, `tokenValues`, `urlForMessage`).
- **Plain names.** Flatten `src/cards/local/` into `src/cards/` as part of this regrouping, name the files
  for what they are (the two commands, the prepared directory, the validator), drop `Local` from the
  identifiers, and move `parseJsonText` to a neutral module. Test files and fixtures follow the source
  names.

### Out

- **`CardsMode` stays.** `"local" | "none"` is the value of the `cards` field of `build --json`
  (`docs/07` section 2.5), and `cardSource: "local"` is a value of `meta.json` (`docs/04`).
  Turning the mode into a boolean would add a translation at the contract's edge.
- The condition on the owner's limits in `cardKey`: deferred (`00-overview.md`).
- The second overlap check of `readOwnerNotes`; the name of `src/cards/limits.ts`: left.
- The helpers the card commands import from the build orchestrator: task 18.
- Any card prompt.

## Acceptance criteria

1. The sequence "read the prepared directory … forbidden terms" exists once; `card check` and the build
   both call it.
2. One module validates a card; the mapping table between two sets of step names is gone.
3. Every message, masked value, exit code and `--json` field of `card prepare`, `card check` and `build` is
   byte-identical: the tests of `test/cards/` and of the build pass without edit of an expected string
   (import paths and identifiers aside).
4. A stale, missing, unparsable, oversized or term-holding card is refused by the build exactly as before,
   and no forbidden term appears unmasked in any output.
5. `rg -n "Local" packages/cli/src/cards` finds no identifier left that distinguishes nothing;
   `cardSource: "local"` and `CardsMode` are untouched.
6. `packages/cli/test/contract.test.ts` (source-tree invariants) passes.
7. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- Three commits: the single evaluation, the single validator, then the renames (`git mv`), so that the
  rename diff carries no logic.
- The build passes its own files directory, kept card and facts to the take, where `card check` reads the
  prepared directory: the shared function takes these as inputs.

## Execution notes
