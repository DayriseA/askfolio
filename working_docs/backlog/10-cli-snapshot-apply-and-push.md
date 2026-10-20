# 10 — CLI snapshot apply, list, rollback and push
**Status:** todo
**Depends on:** 09
**Human required:** no
**Size:** L
## Goal
The host-side commands `askfolio snapshot apply`, `snapshot list` and `snapshot rollback <version>` implement the store algorithm of `docs/04-snapshot-and-manifest.md` §9, and `askfolio push --target (local:<dir> | fly:<app>)` packages changed projects reproducibly, transports them, and runs `apply`. The `local:` target is fully verified here; the `fly:` transport is implemented and unit-tested against a fake `flyctl` runner (real use in task 20).
## Governing documents
- `docs/04-snapshot-and-manifest.md` §9.1 (incoming layout, `PushDescriptor`), §9.2 (14-step algorithm), §9.3 (rollback), §3.3 (validation)
- `docs/07-maintainer-cli.md` §2.6 (push: preconditions, plan, packaging, transports, health check, output), §2.7, §2.8, §1.2 (exit codes 8, 9, 10), §1.4 (`push-state.json`)
- `docs/02-architecture.md` §5.3 (store, pruning guard)
- `docs/10-configuration-reference.md` §3 (`ASKFOLIO_SNAPSHOT_KEEP_VERSIONS`, `ASKFOLIO_PUBLIC_URL`, `ASKFOLIO_DATA_DIR`)
- `AGENTS.md` rule 15 (only the upload transport is Fly-specific)
- `00-spec-feedback.md` S02 (Windows semantics), S19 (when a version stopped being current), S36 (suspended machine)
## Scope
### In
- `snapshot apply [--data-dir] [--push] [--keep] [--json]`: steps 1-14 exactly: `snapshots/.apply.lock` with `O_EXCL` (pid, start time; stale after 15 min with dead pid; else exit 8 `apply_in_progress`); push selection and cleanup; push validation (schema, sizes, SHA-256, no unlisted file); streaming archive validation (regular files and directories only; no absolute paths, `..`, `\`, NUL, control characters; allowed prefixes; ≤ 20,000 entries and ≤ 256 MiB uncompressed per archive); `versions/<new>.tmp/` with collision suffixes; bundle extraction and `formatVersion` check; per project extract or hard-link from `current` (`link()`, copy on `EXDEV`/`EPERM`), `missing_base` on absent base or tree-hash mismatch; permissions `0444`/`0555`; full validation; fsync and rename; atomic `current` rewrite through `current.tmp-<8 hex>`; delete the push; prune to `N` (≥ 2) never touching `current` nor a version that stopped being current < 10 min ago; remove leftover `*.tmp`; release lock; result line or `--json` `{"ok":true,"version",…,"projects":{"shipped","reused","removed"}}`. Failure before step 12: delete tmp, move push to `incoming/failed/<pushId>/`, `current` untouched, exit 8 with `{"ok":false,"error":{…}}`.
- `snapshot list [--data-dir]`: table of §2.8 (version, `builtAt`, project count, size, validity, `*` current).
- `snapshot rollback <version> [--data-dir]`: same lock, validate, step 12 with that name, no pruning.
- `push --target … [--dry-run] [--full] [--remote-data-dir]`:
  - preconditions (exit 10): built snapshot exists; `askfolio.yaml` SHA-256 equals `lock.json.configSha256` (`build_stale`); no `cardPending` (`card_pending`); every project directory matches its `dirHash`;
  - plan against `push-state.json[target]`: `ship` (changed or never pushed, all with `--full`), `keep`, `remove`, `bundle` lines as in §2.6; `nothing to push` exits 0;
  - packaging in `.askfolio/outgoing/<pushId>/`: one `project-<id>.tar.gz` per shipped project, `bundle.tar.gz`, `push.json`; reproducible tars (sorted, regular files and directories only, POSIX paths, modes 0644/0755, mtime 0, uid/gid 0);
  - `local:<dir>`: copy into `<dir>/snapshots/incoming/<pushId>/` with `push.json` last, then run the apply algorithm in process with `--data-dir <dir>`;
  - `fly:<app>`: the exact `fly ssh console` / `fly sftp put` sequence of §2.6 with `<D>` = `--remote-data-dir` (default `/data`), file by file, `push.json` last; success decided by parsing the last stdout line of `apply --json`, not flyctl's exit code;
  - `ASKFOLIO_PUBLIC_URL` set: health check after apply, warning on version mismatch;
  - `push-state.json` updated only on success (outgoing directory kept on failure); exit 9 `transport_failed`, 8 relayed apply errors (suggest `--full` on `missing_base`).
### Out (explicitly deferred to which task)
- Running against a real Fly app, image packaging of the CLI: 20.
- `log export`: 20.
## Deliverables
- `packages/cli/src/store/{apply,lock,archive,prune,rollback,list,history}.ts`, `packages/cli/src/push/{plan,package,transport-local,transport-fly,push-state}.ts`, `packages/cli/src/commands/{push,snapshot-apply,snapshot-list,snapshot-rollback}.ts`
- `packages/cli/test/store/*.test.ts`, `packages/cli/test/push/*.test.ts`
## Acceptance criteria
1. Push to an empty `local:` store creates `versions/<v>/` and `current`; a second push after changing one project ships only that project and the bundle, and unchanged project files in the new version share inodes with the previous version (`nlink > 1`; on filesystems without hard links the copy fallback is logged).
2. Every archive validation rule rejects a crafted archive (symlink entry, `../x`, absolute path, `\`, an entry outside the allowed prefix, an unlisted file in the push directory, wrong SHA-256) with exit 8, `current` unchanged and the push moved to `incoming/failed/`.
3. Two concurrent applies: the second exits 8 `apply_in_progress`; a stale lock with a dead pid older than 15 minutes is removed.
4. Pruning keeps `N` newest, never `current`, never a version that stopped being current less than 10 minutes ago (fake clock), and removes leftover `*.tmp`.
5. `snapshot rollback <older>` switches `current` after validation and does not prune; a subsequent incremental push whose base no longer matches fails with `missing_base`; `push --full` succeeds.
6. `push --dry-run` writes nothing outside `.askfolio/outgoing/` and transfers nothing; two packagings of the same snapshot give byte-identical archives.
7. Preconditions: editing `askfolio.yaml` after build → exit 10 `build_stale`; `cardPending` → exit 10 `card_pending`.
8. The fly transport, run against a fake runner, issues exactly the command sequence of §2.6 (argument arrays asserted), uploads `push.json` last, and treats a missing or `{"ok":false…}` last line as failure regardless of the runner's exit code.
9. `snapshot apply --json` prints one JSON line on success and on failure.
## Verification
```bash
pnpm --filter @askfolio/cli test -- store push
pnpm build
data=$(mktemp -d)
set -a; . ./.env.backlog; set +a
node packages/cli/dist/bin.js push --target "local:$data" --workspace "$BACKLOG_OWNER_WORKSPACE"; echo "exit=$?"   # 0
node packages/cli/dist/bin.js snapshot list --data-dir "$data"            # one version, marked * and VALID yes
pnpm lint && pnpm typecheck && pnpm test
```
## Notes for the implementer
- S19: the spec does not say how `apply` knows when a version stopped being current. Default: record switch events in `snapshots/.history.json` (`[{ version, currentFrom, currentUntil }]`, written atomically by `apply` and `rollback`), and add a "Decision (this document):" line to `docs/04` §9.2. When the file is missing or unreadable, prune nothing in that run and log a warning.
- S02 answered: `push` (both targets) must work natively on Windows 10 and Linux/macOS; `snapshot apply|list|rollback` as commands are Linux only, but the in-process apply run by `push --target local:` on Windows uses these degradations: directory `fsync` is skipped where the platform refuses it (`EPERM`/`EISDIR` on win32), read-only modes are applied best-effort, and pruning clears the read-only attribute before deleting. Log each degradation at debug level. The host (Linux) path stays strict.
- Rename of `current.tmp-*` over `current` must be atomic on the target filesystem; on Windows use `fs.rename` (replace semantics) and accept the documented weaker guarantee.
- Generate `pushId` as `<YYYYMMDDTHHMMSSZ>-<8 hex>` in UTC.
- S36: before the `fly:` transport, if `ASKFOLIO_PUBLIC_URL` is set, call `GET /v1/health` once to wake a suspended machine; otherwise rely on flyctl.
- If the session runs out, split `push` (plan, packaging, transports) into `10a`.
## Execution notes
