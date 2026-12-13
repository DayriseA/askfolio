# 12 — Tests of the CLI: redundancy, names, placement

**Status:** todo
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
