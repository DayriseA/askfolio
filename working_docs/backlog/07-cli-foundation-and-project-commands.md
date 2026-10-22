# 07 — CLI foundation, init and project commands
**Status:** done
**Depends on:** 04
**Human required:** no
**Size:** L
## Goal
The `askfolio` binary exists with the global flags, exit codes, JSON output mode, workspace discovery and workspace lock of `docs/07-maintainer-cli.md` §1, full validation of `askfolio.yaml` with `askfolio.yaml:<line>:<col>: <message>` errors, and the commands `init`, `project add`, `project update` and `project remove` (without index/manifest regeneration), writing `lock.json` atomically.
## Governing documents
- `docs/07-maintainer-cli.md` §1.1-1.4, §2.1-2.4, §4 (troubleshooting messages)
- `docs/04-snapshot-and-manifest.md` §1 (config, validation table), §2 (`lock.json`), §4.1 (ref resolution rules), §7 (`PROFILE.md` template)
- `docs/10-configuration-reference.md` §3 (CLI variables), §7 (validation rules)
- `AGENTS.md` (errors shape, English, Conventional Commits)
- `00-spec-feedback.md` S02, S09, S13, S43
## Scope
### In
- `packages/cli/src/bin.ts` and a command dispatcher (`init`, `project add|update|remove`; later tasks add `build`, `push`, `log export`, `eval`); unknown command or flag → exit 2 `invalid_request`.
- Global flags `--workspace` (ignored by `log export`, which needs no workspace, `docs/07` §1.1), `--verbose` (debug logs on stderr), `--json` (exactly one JSON document on stdout at the end; errors as `{ "error": { "code", "message" } }`), `--help`, `--version` (package version).
- `CliError(code, message, exitCode)` with the exit-code table of §1.2 as the single mapping.
- Workspace discovery: nearest ancestor containing `askfolio.yaml`; `workspace_not_found` exit 3.
- Workspace lock `.askfolio/.busy` (exclusive create, pid and start time, stale when pid dead) → `workspace_busy` exit 12, released in `finally`.
- Config loading: `yaml` Document API with line counter; `AskfolioConfigSchema` issues mapped to `line:col`; plus the filesystem and git rules of `docs/04` §1.3: insecure `http://`, credentials in URL, unrecognised source, local source not a git work tree, invalid glob (picomatch compile, `dot: true`, case-sensitive), missing profile file, unknown `scan.allow[].target`. Exact messages of the table. Exit 3 `invalid_config`.
- Environment via `parseCliConfig(env, command)` from `@askfolio/shared` (S13).
- `init [--owner-name] [--owner-email]` exactly as §2.1 (creates only what is missing, appends `.askfolio/` to `.gitignore`, never overwrites, prints the four lines).
- Git layer: `resolveRef(source, ref)` → `{ commit, committedAt, resolvedRef }` using `git ls-remote` for remote sources (full hash used as is; name looked up as `refs/heads/<ref>` then `refs/tags/<ref>`, peeled `^{}`; both present → `ref_not_found` unless written `heads/<ref>` or `tags/<ref>`) and `git -C <path> rev-parse --verify <ref>^{commit}` for local sources; `committedAt` from the commit (for remote sources, after a shallow fetch into `.askfolio/cache/<id>.git`). Failures → exit 4 `source_unreachable` / `ref_not_found`. No credentials are stored or passed explicitly.
- `project add <id> --source --tier [--ref] [--title]`, `project update (<id> | --all) [--ref]`, `project remove <id>` per §2.2-2.4, editing `askfolio.yaml` while preserving comments and order, writing `lock.json` (`lockVersion: 1`, `LockProject` fields known at pin time; build fields `null`/empty) atomically (write temp, fsync where supported, rename).
### Out (explicitly deferred to which task)
- Regenerating `index.md` and `manifest.json` on `project remove`: 11.
- Fetching file content, filtering, scanning, cards: 08-10. `build`: 11.
## Deliverables
- `packages/cli/src/{bin,errors,output,workspace,lock-file,config-file,git}.ts`, `packages/cli/src/commands/{init,project-add,project-update,project-remove}.ts`
- `packages/cli/test/**` with fixture git repositories created in temporary directories by the tests (`git init`, commits, tags, branches)
## Acceptance criteria
1. Every row of the `docs/04` §1.3 validation table, including the reserved id `profile` row added by task 04 (S26), has a test that produces the exact message with a correct `line:col` and exit code 3.
2. `askfolio init` in an empty directory creates `askfolio.yaml` (`version: 1`, owner block, `profile: profile/PROFILE.md`, `projects: []`), `profile/PROFILE.md` (template of `docs/04` §7), `.askfolio/`, and a `.gitignore` containing `.askfolio/`; a second run changes nothing and exits 0.
3. `project add` on a local work-tree source pins the commit of the requested branch, appends the project to `askfolio.yaml` with comments preserved byte-for-byte elsewhere, and writes `lock.json` that passes `LockFileSchema`.
4. A branch and a tag with the same name produce `ref_not_found` (exit 4); `heads/<name>` and `tags/<name>` resolve; a 7-character hash is rejected by validation (exit 3).
5. `project update` after a new commit moves the pin and prints `old → new (N commits)`; with no new commit prints `unchanged`.
6. `project remove` deletes the entry from `askfolio.yaml` and `lock.json`, and `.askfolio/snapshot/projects/<id>/` and `.askfolio/cache/<id>.git` when present; unknown id → exit 3.
7. With `--json`, stdout is exactly one parseable JSON document for success and for every error; logs go to stderr only.
8. A second CLI process during a held lock exits 12 `workspace_busy`.
9. Running any command never prints a URL with credentials and never reads `process.env` outside the config module (grep test on `packages/cli/src`).
## Verification
```bash
pnpm --filter @askfolio/cli test
pnpm build
ws=$(mktemp -d) && repo=$(mktemp -d)
git -C "$repo" init -q -b main && echo "# demo" > "$repo/README.md" && git -C "$repo" add . && git -C "$repo" -c user.name=t -c user.email=t@example.com commit -qm init
node packages/cli/dist/bin.js init --workspace "$ws" --owner-name "Test Owner" --owner-email owner@example.com
node packages/cli/dist/bin.js project add demo --source "$repo" --tier public --workspace "$ws"; echo "exit=$?"   # exit=0
node packages/cli/dist/bin.js --json project add demo --source "$repo" --tier public --workspace "$ws"; echo "exit=$?"   # duplicate: exit=3, JSON error
cat "$ws/.askfolio/lock.json"
pnpm lint && pnpm typecheck && pnpm test
```
## Notes for the implementer
- Spawn `git` with `child_process.spawn` and an argument array, never a shell. Set `GIT_TERMINAL_PROMPT=0` so a missing credential fails instead of hanging.
- `project add`/`update` only resolve and pin; they do not clone the full tree (S43: roadmap says "clone", `docs/07` says "resolves"; follow `docs/07`). A shallow fetch to read `committedAt` is acceptable.
- Local sources: write `source.kind: "local"` in the lock; the path is never written to the snapshot later (`docs/04` §3.1).
- S02 answered: every command of this task must work natively on Windows 10 (Git Bash and PowerShell) and on Linux/macOS. Normalise paths to POSIX form only where the spec says "POSIX"; keep `source` exactly as the owner wrote it; resolve `git` through `PATH`; tests must pass on win32 and Linux.
- Argument parsing default (S09): `node:util` `parseArgs` with a small subcommand dispatcher; YAML: `yaml`; globs: `picomatch`.
- If the session runs out, split `project update|remove` into `07a`.
## Execution notes

### What was done
- `packages/cli/src/`: `bin.ts` (captures the process context, runs `main.ts`); `main.ts` (dispatcher on `node:util` `parseArgs` with the union of every command's flags, then a per-command flag check; `init`, `project add|update|remove`; unknown command, flag or argument → exit 2 `invalid_request`; `--help`, `--version`, `--json` known even when parsing fails); `errors.ts` (`CLI_EXIT_CODES`, the docs/07 §1.2 table, single mapping; `CliError(code, message)` derives `exitCode`); `output.ts` (human lines on stdout, logs on stderr, one JSON document with `--json`, every line through `redactCredentials`); `environment.ts` (the only `process.env` reader; `loadCliConfig` over `parseCliConfig`, S13); `workspace.ts` (discovery, paths, `.askfolio/.busy` lock: exclusive create, pid and start time, stale when the pid is dead, released in `finally`); `config-file.ts` (`yaml` Document API with a line counter, `AskfolioConfigSchema` issues mapped to `line:col`, the filesystem and git rules of docs/04 §1.3, and the text-splice edits); `source.ts` (source forms, credentials); `globs.ts` (picomatch options shared with task 08); `git.ts` (`spawn` with an argument array and `GIT_TERMINAL_PROMPT=0`; `resolveRef` with `ls-remote` or `rev-parse`, peeled tags, branch/tag ambiguity, shallow fetch into `.askfolio/cache/<id>.git` with `refs/askfolio/pin`; `countCommits`); `lock-file.ts`, `atomic-write.ts` (temp file, fsync, rename, directory fsync; win32 skips the directory fsync, logged with `--verbose`, and retries a refused rename), `pin.ts`, `version.ts`, `commands/{init,project-add,project-update,project-remove}.ts`.
- Dependencies of `@askfolio/cli`: `yaml` 2.9.1, `picomatch` 4.0.7, dev `@types/picomatch` 4.0.3. `src/index.test.ts` moved to `test/` (conventions of tasks 04-06).
- `packages/cli/test/` (6 files, 100 tests): `config-validation` (every §1.3 row, exact documented message read from docs/04, `line:col`, exit 3), `config-edit` (byte-for-byte preservation on the docs/04 §1.1 example, flow and block entries, CRLF, comments above removed entries), `git` (local and `file://` remote: branch, peeled tag, ambiguity, `heads/`, `tags/`, full hash, unknown ref, unreachable, cache, counts), `source`, `commands` (criteria 2-8; remote sources through the owner's git configuration, `url.<file URL>.insteadOf` set with `GIT_CONFIG_COUNT`), `contract` (exit table against docs/07 §1.2, `process.env` grep, no shell). Fixture repositories are created under `os.tmpdir()` with the real `git`; the owner's global git configuration is ignored (`GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`); `fetch` throws in every test.

### Decisions and feedback items
- S02 answer applied (Windows checks below), S09 default (parseArgs, `yaml`, `picomatch`), S13 default (`parseCliConfig(env, "init" | "project")`), S43 default (resolve and pin; shallow fetch for `committedAt`), S26 answer (reserved id row tested).
- Added with their defaults applied: S62 (lock entries before any build: placeholders, kept build fields, kept `configSha256`; open point for task 12 noted), S63 (`init` and project command details, JSON shapes, local source resolution, `--all` and `--ref` behaviour), S64 (`project remove` refuses while `scan.allow` targets the project), S65 (invalid CLI variable → exit 2; picomatch `strictBrackets`).
- `project update --ref` resolves the new ref before rewriting `askfolio.yaml` (docs/07 §2.3 says "first"): both files are written only when it resolves (S63).

### Verification
- Container: `pnpm --filter @askfolio/cli test` 6 files, 100 tests passed, 0 skipped; `pnpm build` ok; the Verification block: `init` printed the four lines, `project add` exit 0, the duplicate exit 3 with `{ "error": { "code": "invalid_config", "message": "askfolio.yaml:7:9: duplicate project id \"demo\"" } }`, `lock.json` passes `LockFileSchema` (local source, `refs/heads/main`).
- Baseline (container): lint (biome 148 files, dependency check passed), typecheck, test (shared 270, state 259, cli 100, service 1, widget 1), build: all pass.
- S02 Windows-native checks (host, after `pnpm install --frozen-lockfile && pnpm build`, git 2.53 for Windows): `pnpm --filter @askfolio/cli test` 100/100 on win32; Git Bash: init, add (local path converted to `C:/…`), duplicate `--json` exit 3, update from the workspace and `--all`, `--ref v1` rewrite, branch/tag ambiguity exit 4, a remote source through `url.insteadOf` to a local bare repository (shallow cache), `remove` deleting the cache with its read-only pack files; PowerShell: init twice, add, duplicate, update from a subdirectory, `--json update --all`, insecure URL and short hash exit 3, held lock exit 12, remove and unknown id exit 3. All in temporary directories; the owner workspace was not used.

### Follow-ups
- Task 08 uses `globs.ts` and the cache of `git.ts`; task 11 regenerates `index.md` and `manifest.json` on `project remove` and replaces the S62 placeholders; task 12 implements the S62 requirement (`push` refuses with `build_stale` when a manifest commit differs from its pin) and adds it to docs/07 §2.6.

### Review
The independent review approved with fixes (no blocker, no major); all findings were accepted and fixed in one extra commit: (1) `docs/07` §2.3 now says `--ref` rewrites `ref` in `askfolio.yaml` once the new ref resolves, and a ref that does not resolve changes nothing (S63 note kept); (2) `project update` leaves `lock.json`, and its `cliVersion`, untouched when no entry changed and no `--ref` was written; (3) `[]` alone on its line under `projects:` no longer leaves a blank line on the first `project add`; (4) `project remove` names `.askfolio/lock.json` only when the lock had an entry; (5) the `project add` usage says a relative `--source` resolves against the workspace root; (6) the gap left by a pin moved after the last build is now an explicit task 12 requirement in S62 (`push` compares the manifest commits with the pins and refuses with `build_stale`; docs/07 §2.6 gains the precondition in task 12), cited by the task 12 file; not implemented here. Tests added for 2 to 5; baseline re-run in the container.
