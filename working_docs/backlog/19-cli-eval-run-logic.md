# 19 — CLI eval: run logic out of the command files

**Status:** done
**Depends on:** 18 (number order)
**Human required:** no
**Size:** S-M

Read `00-overview.md` first.

## Goal

The evaluation's run logic lives in a command file, one command imports from another, and two module names
say the opposite of what the modules hold. Put the logic in `src/eval/` and name the modules for their
content. Output, reports and exit codes do not change.

## What is there

- `packages/cli/src/commands/eval.ts` holds the run itself: replaying a case with its session handling
  (`replayCase`, about a hundred lines), the factory of the API grader (`apiGrader`), the merge of the
  grader fingerprint (`withGrader`), besides the command.
- `src/commands/eval-score.ts` imports `apiGrader`, `withGrader`, `EvalServices` and `GraderFingerprint`
  from `src/commands/eval.ts`: a command importing from a command.
- `src/eval/runner.ts` holds no runner: it is the HTTP client of the service (`ServiceClient`,
  `TurnBuilder`). `src/eval/score.ts` does not compute a score: it finishes a run (`gradeCase`,
  `finishRun`, `caseNotes`); the score is computed in `src/eval/scorecard.ts`, with the table formatting.
- Text written twice: the message "session creation failed for every case …" (`src/eval/score.ts` and
  `src/commands/eval.ts`), and the progress line `[i/n] id result time` (`src/commands/eval.ts` and
  `src/commands/eval-score.ts`). `src/commands/eval.ts` also builds a whole score to read its total.
- `packages/cli/src/config-file.ts` holds two independent halves: loading and validating `askfolio.yaml`,
  and the text edits of `project add`, `update` and `remove`. Its tests are already split that way
  (`config-validation.test.ts`, `config-edit.test.ts`).

## Governing documents

- `docs/07-maintainer-cli.md` section 2.7 (`askfolio eval`, the two graders, the report)
- decision D10; `AGENTS.md`: `askfolio eval` is never part of an automated pipeline, and tests never call
  a real provider

## Scope

### In

- Move `replayCase`, `apiGrader` and `withGrader` into `src/eval/`. The two command files keep argument
  handling, wiring and output; neither imports the other.
- Rename `src/eval/runner.ts` and `src/eval/score.ts` for what they hold (the service client; the end of a
  run), with their test files.
- One helper for the session-failure message and one for the progress line.
- Move the editing half of `src/config-file.ts` to its own module next to it.

### Out

- The two graders: they share one path (`graderOf`) as D10 asks, and do not overlap.
- The fold used for eval substrings, the questions digest of `eval score`: specified by `docs/07`
  section 2.7.
- `eval/cases.yaml`.

## Acceptance criteria

1. No file of `src/commands/` imports from another file of `src/commands/`.
2. `src/commands/eval.ts` holds no case replay and no grader construction.
3. The run report (`run.json`), the scorecard, the progress lines and the exit codes are byte-identical: the
   tests of `test/eval/` pass without edit of an expected string (import paths and file names aside).
4. `packages/cli/test/contract.test.ts` still holds, in particular that only the eval code imports the AI
   SDK.
5. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- Moves and renames with `git mv`, in a commit that carries no logic change; the two text helpers in a
  second commit.

## Execution notes

Every claim of "What is there" was confirmed in the code at `16a3001`; none had been done by an earlier task.

Done:

- `src/eval/runner.ts` → `src/eval/service-client.ts`, byte-identical; its importers (`checks.ts`, `report.ts`, the command, `test/eval/fixture.ts`, `units.test.ts`, `case-discrimination.test.ts`) follow.
- `src/eval/score.ts` → `src/eval/run.ts`, which also receives `replayCase` with `CaseRun`, `gradedExpect` and `VISITOR_LIMIT` from `src/commands/eval.ts`. The header names what it now holds.
- `apiGrader` and `EvalServices` → `src/eval/grader.ts`, next to `createGrader` and `loadGraderPrompt`; `GraderFingerprint` → `src/eval/report.ts`, next to `Fingerprint`; `withGrader` → `src/eval/grading.ts`, next to `RecordedFingerprint`. `src/main.ts` imports `EvalServices` from `eval/grader.js`.
- Two helpers in `src/eval/run.ts`: `progressLine` (the `[i/n] id result time` line of both commands) and `checkSessionFailures` (the condition and the `service_unreachable` error of "session creation failed for every case", for `finishRun` and the local path of `eval`). The local path of `eval` counts the cases run directly instead of building a score.
- The editing half of `src/config-file.ts` (from `NewProject` to `checkEdit`) → `src/config-edit.ts`; `findPair` is exported from `config-file.ts` for it. Both headers updated; the three `project` commands and `test/config-edit.test.ts` import from the two modules.

Done differently:

- `score.ts` is named `run.ts` rather than for "the end of a run" only: `replayCase` uses its `caseNotes` and `turnsPass`, and the replay, the grading of a case and the end of the run together are the run, so one module holds them rather than a separate replay module importing from the end-of-run one.
- `GraderFingerprint` goes to `report.ts`, not `grading.ts` next to `RecordedFingerprint`: `grader.ts` (`apiGrader`) needs it, and `grading.ts` imports `grader.ts`.
- Neither renamed module had a test file of its own (their tests are in `test/eval/units.test.ts`, `eval.test.ts`, `local-grader.test.ts`), so no test file is renamed.
- The renames were done without `git mv` (the commit is the orchestrator's); git detects `service-client.ts` as a rename. The task's two-commit split (moves, then the two text helpers) is for the orchestrator to apply or not.

Follow-ups noticed: none in scope. The widget build prints that `askfolio-chat.js` is 232 bytes over its validated size threshold, within the margin; the widget is untouched by this task.
