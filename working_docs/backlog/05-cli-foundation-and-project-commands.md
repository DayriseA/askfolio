# 05 — CLI foundation, init and project commands
**Status:** todo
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
- `packages/cli/src/bin.ts` and a command dispatcher (`init`, `project add|update|remove`; later tasks add `build`, `push`, `log export`, `eval`; there are no host-side commands, D20); unknown command or flag → exit 2 `invalid_request`.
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
- Regenerating `index.md` and `manifest.json` on `project remove`: 09.
- Fetching file content, filtering, scanning, cards: 06-08. `build`: 09.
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
- If the session runs out, split `project update|remove` into `05a`.
## Execution notes
