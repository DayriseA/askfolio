# 17 — CLI cards: one evaluation circuit, one validator, plain names

**Status:** done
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

### Stage 1: the logic

Done:

- One evaluation of a prepared card: `evaluatePreparedCard(input)` in `src/cards/local/prepared.ts`,
  `({ paths, config, project, notes, entry, filesKey, build: BuildFiles | null }) =>
  Promise<PreparedEvaluation>`. It runs the sequence once, in the former order: read the prepared
  directory, staleness, read `card.json`, parse it, the "JSON object" test, the checks
  (`checkCard` on `localValidationContext`), then, for a card that passes the schema, render, size
  (`cardTooLarge`) and the owner's limit (`cardTermFindings`). It returns `missing` / `stale` / `json`
  with the message, or `checked` with the errors, the warnings and `card: { json, markdown, size,
  tooLarge, terms } | null`, and always the prepared directory (`null` for a project never prepared).
  `build` is the build's own files (`filesHash`, `filesDir`, `kept`, `facts`); `null` means the
  prepared `files/` and the facts of `input.json`, as `card check` used them.
- `card check` (`Checker.card`) maps `missing`/`stale`/`json` to its single error entry (kind = step),
  and for `checked` keeps what is its own: the rendered-card scan (`#scanRendered`) and the size
  only when the card's own scan passed, then one `terms` error per finding (`termErrors`). The
  build's take (`takeLocalCard`) maps the same outcome to `card_missing`, `card_stale`,
  `card_invalid` with the fix hint, the count of errors, then the size, then `termFailure`, and
  stops at the first. `staleness` and `currentPrepared` of `take.ts` are gone.
- `stalenessOf(prepared, now)` in `prepared.ts` hashes the prepared `files/` and `owner-notes.md`
  and calls `preparedStaleness`; `evaluatePreparedCard` and `probeLocalCard` both use it (the probe
  keeps its own order: `card.json` before any hashing).

- One validator: `src/cards/local/checks.ts` is merged into `src/cards/validate.ts` (file deleted;
  no file renamed). `checkCard(value, context)` now returns the errors `card check` reports
  (`CheckError`, `CheckWarning`), with the step names of `docs/07` §2.10 (`schema`, `code`, `url`,
  `evidence`, `number`, `scan`), and the scan message `<rule> <fingerprint> <preview>` built once,
  with its `allow` suggestion. `STEP_OF`, `ValidationStep`, `CardCheckError`, `CardCheckWarning`,
  `CardScanMatch`, the lazy `stepsOf` with its memoised scan, and `checkLocalCard` are gone; the
  steps are a plain list (`codeErrors`, `urlErrors`, `evidenceErrors`, `numberErrors`, then the
  scan's errors). The allow suggestion's target is `context.projectId`, which is the `id`
  `checkLocalCard` took (both callers set it from `project.id`). The validation context
  (`localValidationContext`, `urlSourcesOf`, `isBuildManifest`, `filteredPaths`) moved with it,
  unchanged.
- Masking: in the merged module, under "Masking". `shownKey` masks an unknown key of the schema step;
  `shown` masks the text a `url`, `evidence` or `number` message quotes (the former `reported`,
  unchanged: the scan-match rule, `number` excepted, then the forbidden-term rule, by the same
  split/join on the quoted text); the scan preview is masked where it is taken, by `shownPreview` of
  `terms.ts`, as before. The primitives stay in `terms.ts`.
- `test/cards/validate.test.ts`, the three expectations authorised for the documented names and
  message: `step: "urls"` → `"url"`; `["no-code", "urls", "evidence", "numbers"]` →
  `["code", "url", "evidence", "number"]`; `/^roleAndContext: matches the scan rule builtin:email
  \(some…, fingerprint [0-9a-f]{16}\)$/` → `/^roleAndContext: builtin:email [0-9a-f]{16} some…$/`;
  and the type it imports, `CardCheckError` → `CheckError`. `test/cards/local/manifests.test.ts`:
  import path only.

Differences of behaviour (none visible):

- The build's take now renders the card and computes its size and term findings whenever it passes
  the schema, even when a later check failed; before, it stopped before rendering. All three are pure
  computations; the throw is the same, in the same order (checks, then size, then terms).
- `card check` computes the size of a rendered card whose own scan failed, and does not use it
  (`chars`/`estimatedTokens` stay `null`, no `size` error), as before.
- `card check` reads the prepared directory inside the evaluation; in the owner-notes failure branch
  it reads it itself, only to find the directory to rewrite `check.json` in, as before.
- The staleness hashes `owner-notes.md` before `files/` in `card check` (the build already did);
  reading order does not change the result.
- The validator scans the card's strings before the other steps run (it ran them lazily, last);
  all are pure, and the errors keep their step order. The preview of a scan match is computed once
  instead of twice.

Follow-ups noticed: none.

### Stage 2: the names

Done (moves with `git mv`, so git records each as a rename; no logic in this diff):

| Old path | New path |
|---|---|
| `packages/cli/src/cards/local/check.ts` | `packages/cli/src/cards/card-check.ts` |
| `packages/cli/src/cards/local/prepare.ts` | `packages/cli/src/cards/card-prepare.ts` |
| `packages/cli/src/cards/local/prepared.ts` | `packages/cli/src/cards/prepared-dir.ts` |
| `packages/cli/src/cards/local/take.ts` | `packages/cli/src/cards/take.ts` |
| `packages/cli/test/cards/local/check.test.ts` | `packages/cli/test/cards/card-check.test.ts` |
| `packages/cli/test/cards/local/prepare.test.ts` | `packages/cli/test/cards/card-prepare.test.ts` |
| `packages/cli/test/cards/local/fixture.ts` | `packages/cli/test/cards/workspace-fixture.ts` |
| `packages/cli/test/cards/local/{limits,manifests,notes-review,notes}.test.ts` | `packages/cli/test/cards/` (same names) |
| `parseJsonText` of `prepared.ts` | `packages/cli/src/json-text.ts` (new file, the function and its doc comment) |

- Names: the two commands are named after the command they run (`card-check.ts`, `card-prepare.ts`,
  like `askfolio card check`), the model of the prepared directory `prepared-dir.ts`, so no two
  files differ by one letter; the validator keeps `validate.ts`, and the build's take of a card
  keeps `take.ts`. The workspace fixture of the card and build tests is `workspace-fixture.ts`, next
  to the card fixture `fixture.ts`. `parseJsonText` is in `src/json-text.ts` beside the other
  workspace-wide modules, imported by `prepared-dir.ts` and `eval/grading.ts`.
- Identifiers: `takeLocalCard` → `takeCard`, `probeLocalCard` → `probeCard`, `LocalCardInput` →
  `BuildCardInput` (the project as the build sees it; `CardInput` would read as the inputs of
  `input.json`), `LocalProbe` → `CardProbe`, `localValidationContext` → `validationContext`, the
  orchestrator's variable `takeLocal` → `takePrepared`, and the test fixture's `localWorkspace` →
  `cardWorkspace`.
- Comments: the header of `commands/card.ts` (`cards/local/` → the two command files), the header of
  `build/orchestrate.ts` (`cards/local/take.ts` → `cards/take.ts`, `takeLocalCard` → `takeCard`).
  The header of `test/build/build.test.ts` (`localWorkspace` → `cardWorkspace`). No document of
  `docs/`, `AGENTS.md` or `scripts/` named a moved file or a renamed identifier.
- Test edits: import paths, the renamed identifiers, and the golden file's URL in
  `card-prepare.test.ts` (`../golden/` → `./golden/`, the file moved up one directory).

Left as they are, with the reason:

- "local agent" in comments (`prepared-dir.ts`, `card-prepare.ts`, `render.ts`, `schema.ts`,
  `prompts.ts`, `commands/card.ts`): it describes the writer of the card (D6), not a file.
- `CardsMode`, `"local"` of the `cards` field and of `cardSource`, and the orchestrator's card state
  `"local"` (printed as `card ✔ local`): the task's "Out".
- The temporary directory prefix `askfolio-local-card-ws-` of the workspace fixture: a value, not an
  identifier; it appears in no output a test compares.
- `local` in `push`, `eval` and `git` identifiers (`checkLocalTarget`, `pushLocal`, `LocalResult`,
  `resolveLocal`): a `local:` push target, a local grading, a local repository; outside
  `src/cards`.

`rg -n "Local" packages/cli/src/cards` finds nothing.
