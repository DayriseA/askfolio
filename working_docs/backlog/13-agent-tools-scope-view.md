# 13 — Agent tools over the scope view
**Status:** todo
**Depends on:** 11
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
- Budgets: serialised tool output bytes per turn above `ASKFOLIO_TOOL_RESULT_MAX_BYTES_PER_TURN` → `budget_exhausted` (and a flag the loop reads in 14); more than `ASKFOLIO_MAX_TOOL_CALLS_PER_STEP` calls in one step → `too_many_calls` with the exact messages.
- Trace: successful reads (path, line range) in order, tool calls, steps, `touchedProjects` (map id → tier) updated by the rules of `docs/05` §3.5 (`read_file` content under `files/`, `search_files` ≥ 1 match there, `list_files` entries under it; `CARD.md` never counts); an `onTouch(projectId, tier)` callback fired **before** the tool result is returned (used by the streaming switch in 16).
### Out (explicitly deferred to which task)
- Tool loop, forced answers, prompt: 14. Progress events and SSE: 16.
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
- Symlink fixtures: create them in tests; where the OS refuses (Windows without privileges, S01), skip with a logged reason and make sure the Linux run (task 20 image or the environment chosen in S01) covers them.
- `--max-filesize 1M` is normative even though `maxFileBytes` can reach 4 MiB (S47): keep the flag.
- Tool descriptions name the virtual root and example paths (`profile/PROFILE.md`, `projects/<id>/files/...`) consistently with the Tools section of `system.md` (`docs/05` §1.1).
- Keep tool definitions (names, descriptions, schemas) module constants: byte stability of the cached prefix (`docs/05` §1.3).
## Execution notes
