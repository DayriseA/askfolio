# 10a — CLI log export from the state store
**Status:** todo
**Depends on:** 10
**Human required:** no (uses R8, the development deployment, for the live check)
**Size:** S
## Goal
`askfolio log export [--format json|csv]` reads the anonymous question log from the Convex deployment named by `ASKFOLIO_STATE_URL`, authenticated with `ASKFOLIO_STATE_SECRET`, by paging the secret-gated query `question_log.exportPage`, and writes it to stdout as a JSON array or as CSV with one header row in schema order. It needs no workspace and no LLM key, is read-only, works natively on Windows and Linux (S02), and is verified live against the R8 development deployment.
## Governing documents
- `docs/07-maintainer-cli.md` §2.8 (command, columns, `null` handling, exit codes 0, 2, 9), §1.1 (`--workspace` ignored), §1.2 (exit 9 `state_unreachable`), §1.3 (variables), §4 (troubleshooting row)
- `docs/05-agent-runtime.md` §8.1 (`question_log` fields), §8.2 (`question_log.exportPage`, at most 500 rows per page)
- `docs/06-security-and-abuse.md` §7.1 (secret held by the owner's shell for `log export`), §9 (the log is untrusted visitor input)
- `docs/10-configuration-reference.md` §2.7, §3
- `docs/decisions/D17-owner-side-features.md` (amended by D22), `D22-convex-state-store.md`
- `00-spec-feedback.md` S02, S13 (changed by D22), S50 (changed by D22)
## Scope
### In
- `packages/cli/src/commands/log-export.ts`: configuration through `parseCliConfig(env, "log export")` (task 03): missing `ASKFOLIO_STATE_URL` or `ASKFOLIO_STATE_SECRET` → exit 2 with the variable name, never its value; pages `question_log.exportPage` through the caller of `@askfolio/state` (`createHttpCaller`, task 04b) until the cursor is done; any `StateUnavailableError` (network, timeout, `state_unauthorized`) → exit 9 `state_unreachable`.
- Output: JSON array (default) of the rows with the fields of `QUESTION_LOG_COLUMNS` (task 04b), `_id` and `_creationTime` omitted; CSV (`--format csv`): one header row equal to `QUESTION_LOG_COLUMNS`, RFC 4180 quoting (fields with comma, quote, CR or LF quoted, quotes doubled), `null` as an empty field, booleans `true`/`false`, LF line endings; streamed page by page, never buffering the whole log.
- `--workspace` accepted and ignored; `--json` has no extra effect (the output is already JSON with the default format).
### Out (explicitly deferred to which task)
- Exporting the production log: 20 (live) and the owner afterwards.
- Analysing the log: never part of the CLI (`docs/06` §9).
## Deliverables
- `packages/cli/src/commands/log-export.ts`, `packages/cli/src/log-export/{csv,pager}.ts`
- `packages/cli/test/log-export.test.ts` (`ConvexStateStore`-independent: the `convex-test` caller of `@askfolio/state` seeded with rows, and a fake failing caller)
## Acceptance criteria
1. With 1,200 seeded rows, the JSON output is one array of 1,200 objects in `at` order, fetched in three pages; the CSV output has 1,201 lines and its header equals `QUESTION_LOG_COLUMNS`.
2. A `question` containing a comma, a quote and a newline round-trips through the CSV (parsed back by the test); a `null` `question` (job-offer row) is an empty field.
3. Missing `ASKFOLIO_STATE_URL` → exit 2 naming the variable; a wrong secret (`state_unauthorized`) and an unreachable URL → exit 9 `state_unreachable`; no output on stdout in those cases, and no secret in stderr.
4. The command makes no write call: only `question_log.exportPage` is invoked (asserted on the fake caller).
5. Live (R8, development deployment): the command prints a JSON array that contains the `state-smoke` row written by task 04b (or `[]` if retention removed it), and exits 9 with a wrong secret.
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
- S50 as changed by D22: the column list is `QUESTION_LOG_COLUMNS` of `@askfolio/state`, kept equal to the Convex schema by a test in 04b; the former migration-based constant does not exist.
- The question log is untrusted visitor input: write it out as data, never interpret it, and never log row content at any level.
- Never point a verification command at the production deployment in this task; task 20 exports the production log once.
## Execution notes
