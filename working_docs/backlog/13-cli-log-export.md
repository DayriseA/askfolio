# 13 — CLI log export from the state store
**Status:** done
**Depends on:** 12
**Human required:** no (uses R8, the development deployment, for the live check)
**Size:** S
## Goal
`askfolio log export [--format json|csv]` reads the anonymous question log from the Convex deployment named by `ASKFOLIO_STATE_URL`, authenticated with `ASKFOLIO_STATE_SECRET`, by paging the secret-gated query `question_log.exportPage`, and writes it to stdout as a JSON array or as CSV with one header row in schema order. It needs no workspace and no LLM key, is read-only, works natively on Windows and Linux (S02), and is verified live against the R8 development deployment.
## Governing documents
- `docs/07-maintainer-cli.md` §2.8 (command, columns, `null` handling, exit codes 0, 2, 9), §1.1 (`--workspace` ignored), §1.2 (exit 9 `state_unreachable`), §1.3 (variables), §4 (troubleshooting row)
- `docs/05-agent-runtime.md` §8.1 (`question_log` fields), §8.2 (`question_log.exportPage`, at most 500 rows per page)
- `docs/06-security-and-abuse.md` §7.1 (secret held by the owner's shell for `log export`), §9 (the log is untrusted visitor input)
- `docs/10-configuration-reference.md` §2.7, §3
- `docs/decisions/D17-owner-side-features.md`, `D19-convex-state-store.md`
- `00-spec-feedback.md` S02, S13, S50
## Scope
### In
- `packages/cli/src/commands/log-export.ts`: configuration through `parseCliConfig(env, "log export")` (task 03): missing `ASKFOLIO_STATE_URL` or `ASKFOLIO_STATE_SECRET` → exit 2 with the variable name, never its value; pages `question_log.exportPage` through the caller of `@askfolio/state` (`createHttpCaller`, task 06) until the cursor is done; any `StateUnavailableError` (network, timeout, `state_unauthorized`) → exit 9 `state_unreachable`.
- Output: JSON array (default) of the rows with the fields of `QUESTION_LOG_COLUMNS` (task 06), `_id` and `_creationTime` omitted; CSV (`--format csv`): one header row equal to `QUESTION_LOG_COLUMNS`, RFC 4180 quoting (fields with comma, quote, CR or LF quoted, quotes doubled), `null` as an empty field, booleans `true`/`false`, LF line endings; streamed page by page, never buffering the whole log.
- `--workspace` accepted and ignored; `--json` has no extra effect (the output is already JSON with the default format).
### Out (explicitly deferred to which task)
- Exporting the production log: 25 (live) and the owner afterwards.
- Analysing the log: never part of the CLI (`docs/06` §9).
## Deliverables
- `packages/cli/src/commands/log-export.ts`, `packages/cli/src/log-export/{csv,pager}.ts`
- `packages/cli/test/log-export.test.ts` (`ConvexStateStore`-independent: the `convex-test` caller of `@askfolio/state` seeded with rows, and a fake failing caller)
## Acceptance criteria
1. With 1,200 seeded rows, the JSON output is one array of 1,200 objects in `at` order, fetched in three pages; the CSV output has 1,201 lines and its header equals `QUESTION_LOG_COLUMNS`.
2. A `question` containing a comma, a quote and a newline round-trips through the CSV (parsed back by the test); a `null` `question` (job-offer row) is an empty field.
3. Missing `ASKFOLIO_STATE_URL` → exit 2 naming the variable; a wrong secret (`state_unauthorized`) and an unreachable URL → exit 9 `state_unreachable`; no output on stdout in those cases, and no secret in stderr.
4. The command makes no write call: only `question_log.exportPage` is invoked (asserted on the fake caller).
5. Live (R8, development deployment): the command prints a JSON array that contains the `state-smoke` row written by task 06 (or `[]` if retention removed it), and exits 9 with a wrong secret.
6. The host build runs the same live command natively on Windows (S02).
## Verification
```bash
node scripts/container.mjs -c 'pnpm --filter @askfolio/cli test -- log-export && pnpm build'
# live, R8 development deployment, in the container:
node scripts/container.mjs -c 'set -a; . ./.env.backlog; set +a; ASKFOLIO_STATE_URL="$BACKLOG_CONVEX_DEV_URL" ASKFOLIO_STATE_SECRET="$BACKLOG_DEV_STATE_SECRET" node packages/cli/dist/bin.js log export --format json | head -c 400; echo; ASKFOLIO_STATE_URL="$BACKLOG_CONVEX_DEV_URL" ASKFOLIO_STATE_SECRET=wrong-secret-of-at-least-32-characters node packages/cli/dist/bin.js log export; echo "exit=$?"'   # array; exit=9
# the same first command on the host after `pnpm install --frozen-lockfile && pnpm build` (S02)
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test'
```
## Notes for the implementer
- S50: the column list is `QUESTION_LOG_COLUMNS` of `@askfolio/state`, kept equal to the Convex schema by a test in 06.
- The question log is untrusted visitor input: write it out as data, never interpret it, and never log row content at any level.
- Never point a verification command at the production deployment in this task; task 25 exports the production log once.
## Execution notes

### What was done
- `packages/cli/src/commands/log-export.ts`: `askfolio log export [--format json|csv]`, configuration through `parseCliConfig(env, "log export")` (exit 2 naming a missing variable), the HTTP caller of `@askfolio/state` (`createHttpCaller`, 30 s per call) or an injected caller, page-by-page output to stdout with backpressure (`drain`), error mapping (`StateUnavailableError` → exit 9 `state_unreachable`, `StateFunctionError` or a malformed page → exit 1), `EPIPE` from the reader ends the export quietly.
- `packages/cli/src/log-export/pager.ts`: pages `exportQuestionLogPage` from `null` until `isDone`; each row reduced to `QUESTION_LOG_COLUMNS` and checked with `QuestionLogRowSchema` of `@askfolio/shared` (no undocumented field, no raw IP can be written); a page of another shape or a cursor that does not move is a handler error. `csv.ts`: RFC 4180 fields, header equal to `QUESTION_LOG_COLUMNS`, LF.
- Dispatcher (`main.ts`): `log export` command, `--format` flag, `missing log subcommand`; a command can declare that `--json` has no effect (`Output.ignoreJson`). `RunServices` gains `stateCaller` and `stateFetch`.
- `@askfolio/shared` `limits.ts`: `LOG_EXPORT_CALL_TIMEOUT_MS` (30 s).
- Tests: `packages/cli/test/log-export.test.ts` (24 tests) against the convex-test deployment of `@askfolio/state` (its test harness, seeded with rows), scripted fake callers, and the real HTTP caller with a stubbed `fetch`. `test/helpers.ts` `cli()` accepts injected services; the CLI vitest config unstubs environment variables (the convex-test harness stubs its secret).
- `docs/07` §1.1 (`--json` has no effect on `log export`) and §2.8 (Decision: output layout, paging and partial output, `EPIPE`, deadline, row checks, exit 1 cases, flags).

### Decisions and feedback items
- S02, S13, S50, S61 and S65 defaults applied (S27 for the named timeout constant).
- Added S74 (output layout, partial output, `EPIPE`, 30 s deadline, exit 1 for function errors and malformed pages, `--json` and `--workspace` ignored, no spreadsheet-formula neutralisation), default applied and recorded in `docs/07` §1.1 and §2.8.

### Deviations
- The Verification command `test -- log-export` was run as `test log-export`, as in tasks 11 and 12.
- The first live run with `| head -c 400` showed `unexpected error: write EPIPE` on stderr once the reader closed the pipe; the command now stops quietly on `EPIPE` (tests added).

### Verification
- Container: `test log-export` 1 file, 24 tests; `pnpm build` passes. Baseline: lint (biome, dependency check), typecheck, test (shared 270, state 259, cli 492, service 1, widget 1), build pass.
- Live, R8 development deployment only, in the container: `log export --format json` prints an array holding the 3 `state-smoke` rows of task 06 (21 keys each, exit 0); `--format csv` 4 lines, header equal to `QUESTION_LOG_COLUMNS`; the wrong secret gives `state_unauthorized`, `state_unreachable`, exit 9, nothing on stdout; an unresolvable host gives exit 9.
- Windows host, natively (after `pnpm install --frozen-lockfile && pnpm build`, from temporary directories): Git Bash, the same JSON command prints the array, the wrong secret exits 9, the CSV has LF only (0 CR bytes), a missing `ASKFOLIO_STATE_URL` exits 2 naming it; PowerShell, `log export --workspace C:\nowhere` exit 0 with 3 rows parsed by `ConvertFrom-Json`, `--json` with the wrong secret exit 9 with an empty stdout. `vitest run log-export contract` natively: 29 tests pass.
- No secret was printed; production was not used.

### Follow-ups
- Task 25: export the production log once with the production values (`docs/07` §2.8).

### Review
The independent review approved with fixes: one major finding and five minor or nit findings, all accepted and fixed. (1) Major: the CSV now neutralises spreadsheet formulas. A text field that starts with `=`, `+`, `-`, `@`, a tab or a CR is written as `'` followed by the text, quoted (the OWASP form). That apostrophe is the only alteration, and JSON stays raw as the lossless format; `docs/07` §2.8 and S74 are updated, with one test per trigger character and an export round-trip. (2) The CLI tests import the state test harnesses from the new `@askfolio/state/testing` subpath export (`test/testing.ts`). It is exported under the `askfolio-source` condition only and is not in `files`, so it is never shipped; `check-deps.mjs` stays green. (3) `--format` is checked before the environment through a `check` hook on `CommandSpec`, with a test that runs without `ASKFOLIO_STATE_URL`. (4) A failed client-side shape check is reported as "returned a page of an unexpected shape" (`UnexpectedPageError`). (5) A stdout `close` stops the export, so no chunk is written after it, and it exits 0 quietly; a test covers it. (6) `docs/07` §2.8 says the CSV is UTF-8 without a BOM and how to import it as UTF-8 in Excel; no BOM is added. After the fixes, the container baseline passes (lint, typecheck, test: shared 270, state 259, cli 495, service 1, widget 1; build) and `test log-export` passes 27 tests, also natively on the Windows host.
