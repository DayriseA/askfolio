# 17 — Agent tools over the scope view
**Status:** done
**Depends on:** 14, 16a
**Human required:** no
**Size:** M
## Goal
The service has the scope view and its strict path resolver, and the three read-only tools `list_files`, `search_files` (ripgrep subprocess) and `read_file`, defined with the AI SDK `tool()` helper and Zod input schemas, with per-turn budgets and a turn trace recording reads, call counts and touched projects with their tiers. They never throw to the model and never return content outside the view.
## Governing documents
- `docs/02-architecture.md` §6 (scope views), §7 (tools)
- `docs/05-agent-runtime.md` §3 (all subsections)
- `docs/04-snapshot-and-manifest.md` §10 (path safety, CVE-2025-53109/53110)
- `docs/06-security-and-abuse.md` T13, §13 (resolver and ripgrep test list, budgets)
- `docs/10-configuration-reference.md` §2.4
- `AGENTS.md` rules 2 and 4
- `00-spec-feedback.md` S34 (leading `/` versus absolute), S47 (`--max-filesize`)
## Scope
### In
- `ScopeView` for `profile`, `project:<id>`, `all` over a pinned `SnapshotVersion`: allowed roots, synthesised ancestor directories (`projects/`, `projects/<id>/`), `meta.json` never visible, summary-only projects without `files/`.
- Resolver, in order (one function, used by all three tools):
  1. reject input containing NUL, a backslash or control characters, or longer than 512 bytes;
  2. strip one leading `/`; `""` and `.` mean the root;
  3. normalise with POSIX rules; reject any remaining `..` and host-absolute forms (drive letters, `//`);
  4. check the virtual path against the allowed roots segment by segment (never a string prefix), or as a synthesised ancestor directory;
  5. join to the version root, `realpath`, and require the real path to equal an allowed real root or start with it plus `/`;
  6. `lstat` every component and refuse symlinks; open files with `O_RDONLY | O_NOFOLLOW` where the constant exists;
  7. return `{ real, virtual, project?, tier? }`, tier from the pinned manifest.
  Errors: `outside_scope` and `not_found` with the exact messages of `docs/05` §3.1; never the real path.
- `list_files` (`path`, `depth` 1-3 default 1, `offset`): sorted depth-first by virtual path, sizes for files, `ASKFOLIO_TOOL_LIST_MAX_ENTRIES` per page, `total`, `nextOffset`.
- `search_files` (`query` 1..200 without NUL or newline, `regex`, `path`, `glob` with the allowed character set and no `..`, `caseSensitive`): `spawn("rg", [...])` without a shell, `cwd` = version directory, exactly the flags of `docs/05` §3.3, roots = allowed roots intersected with `path` as relative paths, never a parent containing `meta.json`; parse `--json` `match` messages; cap `ASKFOLIO_TOOL_SEARCH_MAX_MATCHES` then `SIGKILL`; timer `ASKFOLIO_TOOL_SEARCH_TIMEOUT_MS` then `SIGKILL`, `truncated: true` and `note`; text truncated to 300 chars with `…`; every returned path re-checked; ripgrep regex errors → `invalid_pattern` with the exact message; abort signal kills the process.
- `read_file` (`path`, `offset` 1-based default 1, `limit` default 200, capped at `ASKFOLIO_TOOL_READ_MAX_LINES`): `<n>| <text>` lines with `n` right-aligned to the width of `totalLines`, lines cut at 500 chars (`truncatedLines`), stop at 32 KiB of content, `nextOffset`; directories → `not_a_file`; invalid UTF-8 replaced with U+FFFD.
- `ToolContext` through the AI SDK typed tool context: version, view, trace, budgets, abort signal. Tool results and errors carry `Located` fields (`project`, `tier`).
- Budgets: serialised tool output bytes per turn above `ASKFOLIO_TOOL_RESULT_MAX_BYTES_PER_TURN` → `budget_exhausted` (and a flag the loop reads in 18); more than `ASKFOLIO_MAX_TOOL_CALLS_PER_STEP` calls in one step → `too_many_calls` with the exact messages.
- Trace: successful reads (path, line range) in order, tool calls, steps, `touchedProjects` (map id → tier) updated by the rules of `docs/05` §3.5 (`read_file` content under `files/`, `search_files` ≥ 1 match there, `list_files` entries under it; `CARD.md` never counts); an `onTouch(projectId, tier)` callback fired **before** the tool result is returned (used by the streaming switch in 20).
### Out (explicitly deferred to which task)
- Tool loop, forced answers, prompt: 18. Progress events and SSE: 20.
## Deliverables
- `packages/service/src/tools/{scope-view,resolve,list-files,search-files,read-file,budgets,trace,index}.ts`
- `packages/service/test/tools/*.test.ts` using `writeFixtureSnapshot` from `@askfolio/shared/node`
## Acceptance criteria
1. Resolver: `..` in every position, `%2e%2e` and Unicode look-alike dots (literal, so `not_found`), absolute host paths, backslashes, NUL, a 513-byte path, a planted symlink in a fixture snapshot, `meta.json` of an in-scope project, `projects/app-secret` when only `projects/app` is allowed, a file of another project in `project:<id>` scope — each returns `outside_scope` or `not_found` and never content or a real path.
2. ripgrep: a query starting with `-` or `--` and a query containing `--pcre2` are searched literally (argument array asserted); a glob with `..` or an absolute path is `invalid_input`; a non-compiling regex returns `invalid_pattern`; a pattern matching every line of a large fixture stops at the cap and the process is killed; a 1 ms timeout yields partial results with `truncated: true`.
3. `list_files` on `""` in scope `all` returns `index.md`, `profile/`, `projects/`; on `projects/` returns only the ids of the view; pagination returns every entry exactly once.
4. `read_file` window formatting matches a golden output; `nextOffset` is `null` at end of file; a 32 KiB stop is honoured.
5. Budgets: the seventh call in one step returns `too_many_calls`; reads beyond the byte budget return `budget_exhausted` and set the flag.
6. `touchedProjects`: a search with no match in a private project does not touch it; one match does; reading its `CARD.md` does not; `onTouch` fires before the result is returned (ordering asserted).
7. Tools never throw: every failure path returns `{ error: { code, message } }` with a `ToolErrorCode`.
## Verification
```bash
rg --version
pnpm --filter @askfolio/service test -- tools
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```
## Notes for the implementer
- S34: `docs/04` §10 says reject host-absolute input, `docs/05` §3.1 says strip one leading `/`. Default: strip exactly one leading `/` (virtual root), then reject anything still absolute.
- `rg` must be on `PATH` (R7); tests that need it fail with a clear message when it is missing rather than being skipped.
- Symlink fixtures: create them in tests; where the OS refuses (Windows without privileges, S01), skip with a logged reason and the Linux dev container (S01, task 02a) runs them for real.
- `--max-filesize 1M` is normative even though `maxFileBytes` can reach 4 MiB (S47): keep the flag.
- Tool descriptions name the virtual root and example paths (`profile/PROFILE.md`, `projects/<id>/files/...`) consistently with the Tools section of `system.md` (`docs/05` §1.1).
- Keep tool definitions (names, descriptions, schemas) module constants: byte stability of the cached prefix (`docs/05` §1.3).
## Execution notes
- `@askfolio/shared`: `tools.ts` (root entry) holds the tool contracts: `TOOL_ERROR_CODES` and `ToolErrorCodeSchema`, the exact messages (`TOOL_ERROR_MESSAGES`, `notFoundMessage`), `LocatedSchema`, `ToolErrorSchema` (optional location), the input schemas (`ListFilesInputSchema`, `SearchFilesInputSchema` with `SEARCH_GLOB_PATTERN`, `ReadFileInputSchema`) and the output schemas. `limits.ts` gained the fixed tool values of `docs/05` §3 (`TOOL_PATH_MAX_BYTES`, depth, query and glob lengths, the ripgrep flag values, the 300/500-character cuts, the 32 KiB stop, `READ_FILE_DEFAULT_LIMIT`) and `SEARCH_MAX_OUTPUT_BYTES` (8 MiB, S79 (e)).
- `packages/service/src/tools/`: `scope-view.ts` (`createScopeView`, placement segment by segment, synthesised directories, allowed roots), `resolve.ts` (the one resolver, steps 1 to 7, `realpath` containment against the allowed real root and the canonical version directory, `lstat` of every component), `list-files.ts`, `search-files.ts` (`spawn("rg", args)` without a shell, `ripgrepArgs`, `SIGKILL` at the cap, the timer, the abort signal or the output cap, every path resolved again), `read-file.ts` (`READ_FLAGS` open), `budgets.ts` (`ToolBudgets` from the config, `too_many_calls`, byte charge), `trace.ts` (`TurnTrace`: reads, calls, steps, bytes, budget flag, `touchedProjects`, awaited `onTouch`), `index.ts` (`ToolContext`, the three `tool()` constants with `contextSchema`, `AGENT_TOOLS`, `agentToolsContext`, `createToolContext`, `TOOL_DESCRIPTIONS`). The service gained the `ai` dependency (7.0.148, already in the lockfile for the CLI).
- `docs/05` §3, §3.1, §3.2, §3.3, §3.5: "Decision (this document):" sentences for the choices of S79 (b) to (e) and (g); `ToolError` is `{ error } & Partial<Located>`. No new variable, no change to `docs/02`. The changed documents hold no raw control byte.
- Tests (`packages/service/test/tools/`, 6 files, 75 tests, fixtures from `writeFixtureSnapshot` under `os.tmpdir()`, the read-only one loaded through `loadSnapshot` with the image modes): `resolve.test.ts` (path resolution: 51 hostile paths in the three scopes, the host's absolute path of a real file, CVE-2025-53110 with `app` and `app-secret`, another project and tier, summary-only, 512/513 bytes, literal encoded and look-alike dots, planted symbolic links to outside, to another project, inside the same root and in place of an allowed root, through every tool), `list-files.test.ts`, `read-file.test.ts` (golden windows), `search-files.test.ts` (argument array asserted through a `spawn` spy, flag-like queries searched literally, globs, `invalid_pattern`, cap and timeout with `SIGKILL` asserted on the child, abort, missing `rg`), `budgets-trace.test.ts` (validation-policy input: touched projects, `onTouch` ordering), `tools.test.ts` (definitions byte-stable, never throws, no write and read-only `O_NOFOLLOW` opens through a `node:fs/promises` spy, a `generateText` run with `MockLanguageModelV4` and `toolsContext`). `packages/shared/test/tools.test.ts` checks the codes, messages and glob class against `docs/05` §3. Symbolic-link tests skip with a logged reason only on Windows hosts that refuse links; the container runs them. `rg` missing fails the search tests with a message.

### Decisions and feedback items
- S34 default applied (strip exactly one leading `/`, then refuse anything still absolute). S47 default applied (`--max-filesize 1M` kept).
- Added S79, sub-questions (a) to (h), defaults applied: (a) model-facing JSON Schema derived from the shared Zod schemas with a pass-through validator, validation in `execute`, so every invalid input is `invalid_input`; (b) resolver details (any `..` segment refused, `\p{Cc}` and lone surrogates refused, every file-system error `not_found`); (c) locations on errors and the messages the documents leave open; (d) `list_files` order by the path with its trailing `/`; (e) partial results on every early stop, `search_timeout` for a ripgrep that cannot run, the 8 MiB output cap; (f) `read_file` window details; (g) steps through `TurnTrace.startStep()` (called by the loop in task 18), check order, sticky budget exhaustion; (h) `onTouch` once per project after the byte charge.

### Deviations
- `ToolContext` is defined in `tools/index.ts` and the implementations take the view and their ceilings explicitly, which keeps the files of the deliverables list without an import cycle.
- `TurnTrace.startStep()` must be called by the tool loop of task 18 (`prepareStep`); without it every call of the turn counts in one step.

### Verification
- Container: `rg --version` (ripgrep 13.0.0); `pnpm --filter @askfolio/service test tools` 6 files, 75 tests; `pnpm lint && pnpm typecheck && pnpm test && pnpm build` pass (shared 276, state 273, cli 495, service 371, widget 1). The search and budget files ran six times in a row without a failure (kill timing).
- Acceptance criteria: 1 (`resolve.test.ts`), 2 (`search-files.test.ts`), 3 (`list-files.test.ts`), 4 (`read-file.test.ts`), 5 and 6 (`budgets-trace.test.ts`), 7 (`tools.test.ts`, every failure parsed with `ToolErrorSchema`).

### Follow-ups
- Task 18: call `trace.startStep()` in `prepareStep`, pass `toolsContext: agentToolsContext(context)`, read `trace.budgetExhausted` to force the answer.

### Review
The independent review approved with fixes; findings 1 to 4 are accepted and fixed, finding 5 belongs to task 18. (1) A ripgrep killed by a signal the service did not send (out of memory, a crash) is now `search_timeout`, logged as `tool_search_failed` with the signal name only; a test runs a fake `rg` that kills itself. (2) ripgrep is spawned with `env: {}` (no secret reaches it; `rg` is found on the default search path; `--no-config` kept); a test asserts the empty environment, recorded in S79 (e). (3) The glob schema refuses unclosed `[` or `{` and nested `{` as `invalid_input` before spawning (`hasBalancedGlobBrackets`, one linear pass, matching what ripgrep 13 accepts), with cases in `search-files.test.ts` and the shared contract test. (4) `read_file` reads at most the manifest's `limits.maxFileBytes`, with a test on a file grown after validation (S79 (f)). The missing-ripgrep test now runs a nonexistent program instead of changing `PATH`. Baseline re-run in the container after the fixes: lint, typecheck, test (shared 276, state 273, cli 495, service 374, widget 1) and build pass.
