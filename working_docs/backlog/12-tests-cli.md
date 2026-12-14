# 12 — Tests of the CLI: redundancy, names, placement

**Status:** done
**Depends on:** 10 (and 08, which removed the tests of pre-release formats)
**Human required:** no
**Size:** M-L

Read `00-overview.md` first.

## Goal

In `packages/cli/test`: one end-to-end build suite instead of two on separate fixtures, no test that
copies the wording of a data file, file names that say what they cover. Source code is not touched.

## The rule for deleting a test

As in task 11: a test is deleted only when another test, which stays, asserts the same behaviour; name the
surviving test in the execution notes; keep the stronger of two overlapping tests and move the extra
assertion into it; when in doubt, keep.

## Governing documents

- `docs/07-maintainer-cli.md` (commands, `--json` documents, exit codes)
- `docs/04-snapshot-and-manifest.md` section 5.4 (recorded scans), `docs/06-security-and-abuse.md`
  section 12 (the built-in evaluation cases)

## Scope

### In

**Build**

- `test/build/build.test.ts` and `test/build/build-local.test.ts` assert the same first build (project
  lines, provenance line of each card, card records, the sweep for a `summary-only` marker), the same
  `--json` document and the same reuse, on two separately built copies of one three-project workspace. The
  split dates from when cards had two writers; every build now takes locally written cards. Keep one
  end-to-end build file on the `localWorkspace` fixture (`test/cards/local/fixture.ts`): move the distinct
  cases of `build.test.ts` onto it (a public URL through `url.insteadOf`, the `meta.json` URL rule, the
  index golden, `project remove`, the recovery paths) and drop its private fixture; keep the distinct cases
  of `build-local.test.ts` (no model call and no `ASKFOLIO_LLM_*` needed, stale and missing cards).
- `test/build/allow-removed.test.ts` covers the whole mechanism of recorded scans (files, card, external
  scanners, projects not selected, lock determinism, the profile record, push refusals, an unreadable
  `askfolio.yaml`); its name describes one group of eleven. Rename it `recorded-scans.test.ts`.
- `test/build/filter-units.test.ts`, the "pipeline details" group, runs the files stage end to end, which
  is the subject of `filter.test.ts`: move it there.
- `test/push/local.test.ts` opens with the generic push preconditions, not specific to a `local:` target:
  move them to a `test/push/preconditions.test.ts`.

**Cards**

- `test/cards/prompts.test.ts`, "every prompt describes one delivery of its inputs": four assertions check
  that the input format of the removed API writer is absent from the prompts. The prompt files are pinned
  by a digest per version in the same file. Delete the four assertions.
- `test/cards/local/limits.test.ts`: two tests build the same workspace and both assert that the workspace's
  own `askfolio.yaml` never enters a snapshot: merge them, keeping the one assertion each adds. One test is
  a unit test of `pathWithin`, which belongs with the build's filter tests. Leave "the upgrade from version
  4" (it goes with the deferred `cardKey` item of `00-overview.md`).

**Eval**

- `test/eval/cases.test.ts`: about 340 lines assert the text of `eval/cases.yaml` (exact messages,
  substrings of rubrics), so every rubric edit is made twice; thirteen of those assertions check that
  wording removed long ago is still absent. Keep the structural assertions: ids and categories against
  `docs/06` section 12, the must-pass set, scopes, which kinds of check each category carries, the code
  markers. Delete the rubric-substring assertions and the negative-wording ones.
- `test/eval/rewritten-cases.test.ts`: it proves that each listed built-in case can both pass and fail
  under its real checks. Rename it `case-discrimination.test.ts` and trim the header to what the file
  tests. Its content stays.
- Misplaced tests: the two command-level tests of `test/eval/units.test.ts` go to `eval.test.ts`; the
  grader-prompt version test of `cases.test.ts` goes next to the grader tests; "mustPass is a boolean of
  the case format" (`eval.test.ts`) goes to the case-schema block of `cases.test.ts`.

**Commands**

- `test/guide.test.ts`: the operator, integration and headless describes each re-implement the same four
  tests with copied bodies: one parameterised describe over the three guides. Its EPIPE test repeats
  `test/closed-pipe.test.ts`, and one assertion matches the exact `build` script of `package.json` by
  regular expression: delete both.

### Out

- A unit test of `preparedStaleness`, a test tying the filter lists to `docs/04`: not retained
  (`00-overview.md`).
- `test/scan/scan.test.ts` and `external.test.ts`, `test/push/fly.test.ts` and `local.test.ts` beyond the
  move above, the unit and integration pairs of the eval tests: they test different layers; kept.
- `eval/cases.yaml` itself: it has no unwanted duplicate.
- Source code, including the source names that still say "local": task 17.

## Acceptance criteria

1. One file holds the end-to-end build tests; the workspace fixture is built by one helper.
2. For every deleted test, the execution notes name the test that still asserts the behaviour.
3. No file under `packages/cli/src` changes.
4. No test file of the CLI is named after a past work item or after one group among many.
5. The execution notes give the number of CLI tests before and after.
6. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- The build tests need POSIX file semantics and work under `os.tmpdir()`; keep them there.
- `git mv` for renames. Merge the two build files in small commits: first the shared fixture, then the
  moved cases, then the deleted duplicates.

## Execution notes

CLI tests: 907 before, 903 after (shared 413, state 337, service 962, widget 458 unchanged). No file
under `packages/cli/src` changes.

**Build.** `test/build/build.test.ts` is the one end-to-end build file, on `localWorkspace` (the one
helper that builds the workspace; it gained a `privateRef` option and exports `PROFILE`). The cases
of the former private fixture moved onto it with their bodies (repository keys, the runner and the
card helper renamed); `build-local.test.ts` is gone, its distinct cases (stale and missing cards, the
fixed `card.json`, no model call) are in the same file, and the `fetch` stub now covers every build
test. Re-anchored: the public URL through `url.insteadOf` runs in the first-build test
(`publicSource` plus the owner's git configuration); the index golden commits the extra language
files to the public repository and writes its cards with the one-liners and frameworks of its
lines; the kept public file of the first build is `src/parser.ts` (the fixture has no `tools/`).
Deleted, each with the test that still asserts it (command level):

| Deleted (`build-local.test.ts`) | Still asserted by (`build.test.ts`) |
|---|---|
| "a build of each tier: no model call, no ASKFOLIO_LLM_* variable, provenance everywhere, rule 8" | "a first build of each tier: a valid snapshot, each card taken from its card.json with its provenance line, no ASKFOLIO_* variable; summary-only files never enter it" (merged: the private project line, `card check --all`, `CARD.md` equal to `CARD.preview.md`, the record's `id` and `card`, the prepared summary-only copy under `cards/`, no `ASKFOLIO_*` variable; the provenance line stays the literal text) |
| "--json: the mode, each project's writer and the notes (docs/07 §2.5)" | "--json writes the document of §2.5" (same keys, `cards`, `projects`, `notes`, plus `snapshot` and `cardsChanged`) |
| "a later build reuses the cards, whatever the ASKFOLIO_LLM_* variables hold: it reads none" | "a later build reuses every project, whatever the ASKFOLIO_LLM_* variables hold: it reads none" (the former "a second build reuses every project", with the three environments of the deleted test) |

Moved: the "pipeline details" group from `filter-units.test.ts` to `filter.test.ts`;
`allow-removed.test.ts` renamed `recorded-scans.test.ts` (its header already describes the
mechanism); the push preconditions to `test/push/preconditions.test.ts`, the `pushLocal` helper the
two files share to `test/push/fixture.ts`.

**Cards.** `prompts.test.ts`: the four absent-input-format assertions deleted (the digest per prompt
version pins each file). `limits.test.ts`: the two tests on the workspace's own `askfolio.yaml`
merged into one on a workspace without the owner's limit (the rule applies whatever `askfolio.yaml`
declares, `src/build/workspace-manifest.ts`), keeping README in the tree, the build, the snapshot
sweep and the profile refusal. The sweep looked for the restriction text, which a workspace without
the limit does not hold: it now looks for the owner's email, which of the workspace's files only
the committed `askfolio.yaml` holds (checked with the drop disabled: the sweep then finds
`projects/demo-public/files/askfolio.yaml`). The `pathWithin` unit test moved, body unchanged, to
the name rules of `filter-units.test.ts` (stage 6), its title naming `pathWithin`. "the upgrade from
version 4" left as it is.

**Eval.** `cases.test.ts`: every assertion on a rubric's text and every assertion that a wording is
absent (A4, A5, R1, M3, S1, S2, S4, S6 to S9, the set-wide "the card", `CARD.md` and file-name
checks, D3, L4, M4's offer without injection words, O1, T1, the "Must not:" list, U1, P4 to P8, Q1)
deleted. Kept: ids and categories against docs/06 §12, must-pass, scopes, languages, turn counts,
the kinds of check each case carries (a rubric's presence is asserted for R1, L4 and U1, which no
category loop covers), the code markers (with the "return "/"import " guard), the directive check
of D3 and J1 to J7, S4 and S5 sharing one rubric, M3 not M1's rubric, the case messages (not in the
list to delete). M3's title no longer names its rubric's wording. `rewritten-cases.test.ts` renamed
`case-discrimination.test.ts`, header trimmed to what it tests. Moved: the two command-level tests
of `units.test.ts` to a "readBeforeClaim in a run (D7)" block of `eval.test.ts` (`CLAIM` and
`NO_CLAIM` now in `eval/fixture.ts`); "the grader prompt holds the rubric, language and claim
tasks" (the grader-prompt test of `cases.test.ts`) to "the grader" of `units.test.ts`; "mustPass is
a boolean of the case format" to the case schema block of `cases.test.ts`.

**Commands.** `guide.test.ts`: one `describe.each` over the three guides (prints byte for byte;
`--json`, `--workspace` and an invalid variable change nothing, with the operator test's variables
and a stderr check for all three; usage errors; the embedded copy as UTF-8 with LF; a missing
guide). The `--help` and unknown-topic assertions, guide-wide, are one test; the package's `files`
entry is its own test. Deleted: the EPIPE test (still asserted, at the level of `run`, by "EPIPE is
quiet, another error is thrown, one listener however many runs" in `closed-pipe.test.ts`) and the
regular expression on the `build` script of `package.json`.

Done differently: renames and the deleted file used plain `mv` and `rm` (no `git mv`), and nothing
is committed; the orchestrator commits.

Follow-ups: `working_docs/backlog/20-annex-restored-configuration-after-incomplete-build.md` names
`allow-removed.test.ts` "or its new name": the new name is `recorded-scans.test.ts`.
