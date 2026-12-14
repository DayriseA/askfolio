# 04 — Duplicated helpers: CLI

**Status:** done
**Depends on:** 03
**Human required:** no
**Size:** M

Read `00-overview.md` first.

## Goal

Each small helper that exists in several copies in `packages/cli/src` gets one definition, and generic
helpers stop living in the module where they were first needed. No behaviour changes: every message, exit
code and `--json` document stays byte-identical.

## Governing documents

- `AGENTS.md`
- `docs/07-maintainer-cli.md` (messages and exit codes are part of the contract)

## Scope

### In

- **Scan context.** Building a `ScanContext` from `services.scannerRunner` is copied in
  `src/build/orchestrate.ts`, `src/cards/local/prepare.ts` and `src/cards/local/check.ts`: one function.
- **Read a file or `null` when it is missing.** `readOptionalText` in `src/build/manifest.ts`, the same
  function in `src/scan/index.ts`, a Buffer variant in `src/push/preconditions.ts`, another in
  `src/eval/bind.ts`: one helper with the two return types.
- **Read a regular file or `null`.** `readCardText` and `readJson` in `src/cards/local/prepared.ts`,
  `readRegularFile` in `src/eval/grading.ts`.
- **"refusing to write an invalid X: <schema issues>".** Written in `src/lock-file.ts`,
  `src/build/manifest.ts` and `src/build/meta.ts`: one function.
- **`nameOf`.** Identical in `src/build/filter.ts` and `src/build/stack.ts`.
- **`quoted = JSON.stringify`.** In `src/config-file.ts`, `src/git.ts` and `src/source.ts`.
- **Generic helpers that live in the file filter.** `realDirectory`, `byteOrder` and `formatBytes`
  (`src/build/filter.ts`) are imported by `scan/`, `push/`, `cards/` and `commands/`. Move them to a module
  named for what they are (file-system helpers; byte formatting next to the output helpers).
- **Project selection.** `selectCardProjects` (`src/cards/local/prepared.ts`) copies the selection of
  `runBuild` (`src/build/orchestrate.ts`), and the "unknown project id" message is written again in
  `src/commands/project-update.ts` and `src/commands/project-remove.ts`. One function for the selection, one
  for the message.
- **Width of the id column.** `Math.max(0, ...ids.map((id) => id.length)) + 3` in `src/cards/local/check.ts`,
  `src/cards/local/prepare.ts`, `src/build/orchestrate.ts` and `src/push/plan.ts`.
- **`projectLines` and `projectFlow`** (`src/config-file.ts`) build the same entry list twice.
- **"local source … is not a git repository".** Checked in `src/commands/project-add.ts` and in
  `src/config-file.ts`.
- **`InputFacts` and `CardFacts`** (`src/cards/inputs.ts`): the same type twice.
- **`isBuildManifest`** (`src/cards/local/checks.ts`) restates seven names of `MANIFESTS`
  (`src/build/filter-rules.ts`): build one list from the other.
- **`compactUtc`** (`src/eval/report.ts`) repeats the formatting of the shared `snapshotVersionOf`.

### Out

- The three child-process wrappers (`spawnScanner`, `spawnRunner`, `spawnGit`): their contracts differ
  enough; left.
- `isoSeconds`, `Sha256Schema`, `linesOf`: done in task 03.
- The helpers the card commands import from the build orchestrator, the placeholder and provenance checks,
  the index line format: task 18.
- Test helpers: task 10.

## Acceptance criteria

1. Each helper above has one definition; `rg` for each name shows no second copy.
2. `src/scan/`, `src/push/` and `src/cards/` no longer import a generic helper from `src/build/filter.ts`.
3. No message, exit code or `--json` field changes: the CLI tests pass without edit of an expected string.
4. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- The CLI also runs natively on Windows (`docs/12` section 3.1): a moved file-system helper keeps its exact
  behaviour, retries included.
- `packages/cli/test/contract.test.ts` holds source-tree invariants (which module may import what): read it
  before moving a helper.

## Execution notes

Done: every item of "Scope / In". No message, exit code or `--json` field changed, and no test was
edited.

- **Scan context.** `scanContext(config, env, output, runner)` in `scan/index.ts`, next to
  `ScanContext`; the builder, the preparer and the checker call it.
- **Read or `null` when missing.** `readOptional(path)` (a `Buffer`) and `readOptional(path, "utf8")`
  (a string) in the new `src/file-system.ts`. It replaces `readOptionalText` (`build/manifest.ts`),
  the scan copy (which had moved to `readReport` in `scan/gitleaks.ts`), the Buffer variant of
  `push/preconditions.ts` and the inline copy of `readWorkspaceManifest` (`eval/bind.ts`). The same
  inline pattern in `readLockFile` and `readPushState` uses it too.
- **Read a regular file or `null`.** `readRegularFile` in `file-system.ts`, used by `readCardText`,
  `readJson` (which keeps its `JSON.parse` guard), `eval/grading.ts`, and by check 7 of
  `push/preconditions.ts`, whose `regularText` was a third copy.
- **"refusing to write an invalid X".** `invalidToWrite(what, error)` in `errors.ts`.
- **`nameOf`.** Exported once from `build/filter-rules.ts`; the two inline copies of
  `generated.ts` use it too.
- **`quoted`.** One `quoted` in `output.ts`, used by `config-file.ts`, `git.ts`, `source.ts`,
  `cards/notes.ts` and `eval/checks.ts`.
- **Generic helpers of the filter.** `realDirectory` and `byteOrder` moved to `file-system.ts`,
  `formatBytes` to `output.ts`. No module under `scan/`, `push/`, `cards/` or `commands/` imports
  them from `build/filter.ts` any more.
- **Project selection.** `selectProjects(config, ids | "all")` and `unknownProjectIds(ids)` in
  `config-file.ts`. `runBuild`, both card commands and `project update` select with it;
  `project remove` throws `unknownProjectIds([id])`. The selection removes duplicate unknown ids,
  which `build` already did before `runBuild`.
- **Width of the id column.** `idColumnWidth(rows)` in `output.ts`.
- **`projectLines` and `projectFlow`.** Both build on `projectEntries`.
- **"local source … is not a git repository".** `localSourceProblem(root, path, options)` in
  `source.ts`, used by `checkConfig` and `project add`.
- **`InputFacts`.** Removed; `inputFacts` returns a `CardFacts`.
- **`isBuildManifest`.** `PACKAGE_MANIFESTS` in `filter-rules.ts` holds the six names both lists
  share; `MANIFESTS` and `BUILD_MANIFEST_NAMES` are built from it. The `.csproj` suffix stays in
  both functions, and `isBuildManifest` still does not accept `pubspec.yaml` or `mix.exs`.
- **`compactUtc`.** Its body calls `snapshotVersionOf(time.toISOString())`. The shared schema
  accepts the milliseconds of `toISOString`, and the output is the same.

Stayed or done differently:

- `fetchProject` (`build/fetch.ts`) still writes "local source … is not a git repository" itself.
  It fails with `source_unreachable`, not `invalid_config`, and it needs the resolved path again
  for `hasCommit`, so the shared function would not make it shorter.
- The CSV `quoted` of `log-export/csv.ts` is a different function (CSV quoting) and stays.

Follow-ups noticed:

- `readJson` in `cards/local/prepared.ts` returns a `text` that no caller reads.
- `MANIFESTS` (`filter-rules.ts`) is exported but read only in its own file.
- The build reports `askfolio-chat.js` at 37,884 bytes gzipped, 3 bytes over the validated
  threshold and within the margin. This task does not touch the widget.
