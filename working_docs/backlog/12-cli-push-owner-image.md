# 12 — CLI push: owner image, local target, Convex and Fly deploy
**Status:** done
**Depends on:** 11, 06
**Human required:** no
**Size:** L
## Goal
`askfolio push --target (local:<dir> | fly:<app>) [--dry-run] [--force] [--base-image <ref>] [--fly-config <path>]` implements `docs/07-maintainer-cli.md` §2.6: preconditions, validation, the informational plan against `push-state.json`, the reproducible `snapshot.tar` with the generated owner Dockerfile and `push.json` of `docs/04-snapshot-and-manifest.md` §9.1, the `local:` target (a validated copy into a directory that docker compose mounts read-only), and the `fly:` target (base image version check, Convex functions deployed from the bundled `@askfolio/state` package, then `fly deploy --local-only` of the owner image, then the health check). The `local:` target is verified for real, natively on Windows (S02) and in the container; the `fly:` target is implemented and tested against fake `docker`, Convex CLI and `fly` runners (real use in task 28).
## Governing documents
- `docs/07-maintainer-cli.md` §2.6 (push: preconditions, plan, packaging, targets, steps 1-4 of the Fly target, output, exit codes, command reference), §1.2 (exit codes 8, 9, 10: `deploy_failed`, `version_mismatch`, `target_not_snapshot`), §1.3 (environment: Docker, flyctl, `CONVEX_DEPLOY_KEY` never read by `askfolio`), §1.4 (`push-state.json` fields), §3.1 steps 5-9, §3.7, §3.8 (rollback with `--force`), §4 (troubleshooting rows)
- `docs/04-snapshot-and-manifest.md` §9.1 (packaging rules 1-6), §9.2 (local target), §3.3 (validation)
- `docs/02-architecture.md` §5.3 (snapshot in the service image), §10 (build and ship flow), §11 (owner's machine ↔ host boundary)
- `docs/05-agent-runtime.md` §8.3 (functions deployed before the image, backward compatible)
- `docs/10-configuration-reference.md` §3 (`ASKFOLIO_PUBLIC_URL`), §4 (owner-side `CONVEX_DEPLOY_KEY`), §6 (compose mount of `../snapshot`)
- `docs/decisions/D03-owner-built-snapshot-shipped-in-image.md`, `D18-fly-io-machines-hosting.md`, `D19-convex-state-store.md`
- `AGENTS.md` rules 3, 8 and 15 (the only Fly-specific code path is the image deploy step), "State store" bullet
- `00-spec-feedback.md` S02 (Windows), S09 (tar library), S15 (local target), S55 (running the Convex CLI from the installed package), S62 (`build_stale` when a manifest commit differs from its pin in `lock.json`)
## Scope
### In
- Preconditions (exit 10): a built snapshot exists; SHA-256 of `askfolio.yaml` equals `lock.json.configSha256` (`build_stale`); no `cardPending` (`card_pending`); every project directory matches its `dirHash`. Then `validateSnapshot` (exit 8 `snapshot_invalid`).
- Plan against `push-state.json[target]`: `changed`, `new`, `unchanged`, `removed` per project (informational: the whole snapshot always ships); `nothing to push` and exit 0 when the manifest and the base image equal the last successful push to that target, unless `--force`.
- Packaging in `.askfolio/outgoing/<pushId>/` (`pushId` = `<YYYYMMDDTHHMMSSZ>-<8 hex>`, UTC): `snapshot.tar` (regular files and directories only, POSIX paths sorted by byte order, mtime 0, uid and gid 0, files `0444`, directories `0555`, byte-identical for the same snapshot; `tar-stream`, S09), the three-instruction `Dockerfile` of §9.1 (`FROM <base image>`, `ADD snapshot.tar /snapshot/`, the two `LABEL`s), `push.json` (`PushDescriptorSchema`, task 04). `--dry-run` computes the plan and the archive size, writes nothing outside `.askfolio/outgoing/`, deploys nothing.
- `local:<dir>`: refuses (exit 10 `target_not_snapshot`) a directory that is neither empty nor holds a `manifest.json`; empties it, copies the validated snapshot, prints `restart the service to load it (docker compose restart askfolio)`; no image, no Convex deploy; records `push-state.json` without `image`. Works natively on Windows (S02): no POSIX modes needed on the copy.
- `fly:<app>`, in order, each step through an injectable runner, a failing step ending with exit 9 `deploy_failed` naming the step, `push-state.json` untouched and the outgoing directory kept:
  1. base image: `--base-image`, default `askfolio:<CLI version>`; `docker image inspect` reads `org.opencontainers.image.version`, which must equal the CLI version (exit 10 `version_mismatch`, before any deploy);
  2. state functions: the Convex CLI's `convex deploy`, run with the CLI's own environment (so `CONVEX_DEPLOY_KEY` passes through unread), from the directory of the installed `@askfolio/state` package, resolved at run time (S55);
  3. image deploy, the only Fly-specific step: exactly `fly deploy <outgoing dir> --app <app> --config <fly.toml> --dockerfile <outgoing dir>/Dockerfile --local-only --image-label <pushId> --ha=false`, `<fly.toml>` = `--fly-config`, default `<workspace>/fly.toml`;
  4. verify: when `ASKFOLIO_PUBLIC_URL` is set, `GET /v1/health` must report the pushed `snapshot.version`; a mismatch or `state: "degraded"` is a warning.
  On success `push-state.json[target]` records `pushId`, `pushedAt`, `snapshotVersion`, `manifestSha256`, `baseImage`, `image` (`registry.fly.io/<app>:<pushId>`) and the project `dirHash` map.
- Output and `--json` as in §2.6; `@askfolio/cli` gains the dependency `@askfolio/state: workspace:*` (allowed by `AGENTS.md`, `cli` uses it only to locate the Convex functions here and for `log export` in 13).
### Out (explicitly deferred to which task)
- The generic image (`deploy/Dockerfile` with its OCI version label), a real Convex production deploy, a real `fly deploy`, `fly.toml` and Fly secrets: 25 (the generic image and `fly.toml`) and 28 (the deploys and the secrets).
- `log export`: 13.
## Deliverables
- `packages/cli/src/push/{preconditions,plan,package,tar,dockerfile,push-state,target-local,target-fly,runner,health}.ts`, `packages/cli/src/commands/push.ts`
- `packages/cli/test/push/*.test.ts` (fixture snapshots from `writeFixtureSnapshot`, fake runners recording argument arrays and environments)
## Acceptance criteria
1. `push --target local:<empty dir>` writes a snapshot whose tree hash equals the built one; a second push replaces it; a directory holding an unrelated file is refused with exit 10 `target_not_snapshot` and left untouched; an unchanged second push prints `nothing to push` and exits 0, and `--force` pushes again.
2. Two packagings of the same snapshot give byte-identical `snapshot.tar`; every entry is a regular file or a directory, sorted, mtime 0, uid and gid 0, mode `0444` or `0555`; the outgoing directory holds exactly `snapshot.tar`, `Dockerfile` and `push.json`; `Dockerfile` equals the three instructions of §9.1; `push.json` passes `PushDescriptorSchema` and its `tarSha256` matches the archive.
3. Nothing from the workspace other than `snapshot.tar` reaches the build context: the `fly deploy` working directory is the outgoing directory (asserted on the argument array), and a summary-only fixture project contributes no `files/` entry to the archive.
4. Preconditions: editing `askfolio.yaml` after build → exit 10 `build_stale`; `cardPending` → exit 10 `card_pending`; a hand-edited project file → exit 10; a snapshot made invalid → exit 8.
5. Fly target with fake runners: the exact sequence `docker image inspect`, then `convex deploy` (working directory = the resolved `@askfolio/state` package, environment passed through unchanged), then the exact `fly deploy` argument array of §2.6; a version label mismatch exits 10 `version_mismatch` with no deploy step run; a failure at the Convex step runs no `fly deploy`; every failing step exits 9 naming the step and leaves `push-state.json` unchanged.
6. Health verification: a matching version passes; a mismatching version or `state: "degraded"` prints a warning and still exits 0; without `ASKFOLIO_PUBLIC_URL` no request is made.
7. `packages/cli/src` never reads `CONVEX_DEPLOY_KEY` (grep: no `process.env` access outside the config module, and the name appears in no source string other than help and error texts) and never prints environment values.
8. `push --target local:` works natively on Windows from the host build (S02), and in the container.
## Verification
```bash
node scripts/container.mjs -c 'pnpm --filter @askfolio/cli test push && pnpm build'
pnpm install --frozen-lockfile && pnpm build                                                    # on the host (S02)
set -a; . ./.env.backlog; set +a                                                                # on the host
node packages/cli/dist/bin.js push --target "local:$PWD/snapshot" --workspace "$BACKLOG_OWNER_WORKSPACE"; echo "exit=$?"   # 0, on the host
ls snapshot; git status --porcelain snapshot                                                    # manifest.json index.md profile projects; nothing listed (ignored)
node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --dry-run --workspace "$BACKLOG_OWNER_WORKSPACE"; echo "exit=$?"   # plan and size, deploys nothing, on the host
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test'
```
## Notes for the implementer
- S55 default: resolve the package directory with `import.meta.resolve("@askfolio/state/package.json")` and run the `convex` binary of that package's own dependency with `process.execPath` and an argument array (no shell, no `npx` download); add `--yes` only if the installed Convex CLI prompts without it. `docs/07` §2.6 marks "the Convex CLI deploys correctly from an installed `@askfolio/state` package directory" as not verified: here, check that the resolved directory contains `convex/` and that `<convex bin> --version` runs from it (no network, no key); the real deploy is verified in task 28.
- The CLI deploys the Convex functions of its own version, hence the `version_mismatch` check against the base image label (`docs/04` §9.1 rule 4). Read the CLI version from its `package.json`, once.
- Docker's `ADD` of a local tar keeps the archive's modes and ownership (`docs/04` §9.1 rule 2, to check against the Docker documentation): if it does not, use the documented fallback and record it as a follow-up for task 25, which builds the first owner image locally.
- S15: the local target in development is `<askfolio checkout>/snapshot`, gitignored (`/snapshot/`), mounted read-only by `deploy/docker-compose.yml` (`../snapshot:/snapshot:ro`).
- `fly deploy` restarts the machine whatever its state; no wake-up call is needed before the deploy.
- `.env.backlog` holds `ASKFOLIO_PUBLIC_URL`: `push --target local:` must not call it, and `--dry-run` must not either.
- The Fly target runs only on the host (Docker, flyctl, owner workspace); its tests use fake runners and run in the container.
- If the session runs out, split the Fly target (criteria 5-7) into a follow-up task file inserted right after this one, before 13.
## Execution notes

### What was done
- `packages/cli/src/commands/push.ts`: the command under the workspace lock (target parsing, preconditions, plan, `nothing to push` unless `--force`, the two targets, `push-state.json` written on success only), wired into `main.ts` with `--target`, `--dry-run`, `--force`, `--base-image`, `--fly-config`; `RunServices` gains the injectable runner, `fetch` and state-package resolver.
- `packages/cli/src/push/`: `preconditions.ts` (exit 10 checks including S62, then `validateSnapshot`, exit 8), `plan.ts`, `push-state.ts` (strict schema reusing the `PushDescriptorSchema` field schemas, atomic write), `tar.ts` (`tar-stream`, S09: sorted, mtime 0, 0:0, 0444/0555, PAX for long or non-ASCII names, every file hashed while archived), `package.ts` (outgoing directory, archived content checked against the validated tree hashes, `push.json` through `PushDescriptorSchema`), `dockerfile.ts`, `target-local.ts` (refusals, staged copy, Git Bash drive paths), `target-fly.ts` (steps 1-3, `resolveStatePackage` with `import.meta.resolve`, S55), `health.ts`, `runner.ts` (spawn without a shell, environment passed as is).
- `@askfolio/cli` depends on `@askfolio/state: workspace:*` (used only to locate the Convex functions); `@askfolio/state` `files` now ships `convex` and `src` (the functions import `src/`); `PUSH_HEALTH_TIMEOUT_MS` (15 s) added to `@askfolio/shared` `limits.ts`.
- Tests (`packages/cli/test/push/`, 34 tests, plus one contract test): packaging (byte-identical archives, metadata, sort order with `a-b` / `a/b`, PAX names, tree hash of the extracted archive, summary-only contributes no `files/`, tampered content refused), preconditions (exit 10 x5 incl. S62, exit 8), local target (copy, tree hash, nothing to push, `--force` removes stray entries, refusals, dry run, relative path, plan statuses, no request with `ASKFOLIO_PUBLIC_URL` set), Fly target with `FakeRunner` (exact sequence and argument arrays, working directories, environment identity, version mismatch, each failing step, missing tools, missing `fly.toml`, dry run, usage errors), health (match, mismatch, degraded, null snapshot, HTTP 503, network error, no URL), S55 offline check (`convex --version` from the resolved directory), `CONVEX_DEPLOY_KEY` only in help and error texts.
- `docs/07` §1.4, §2.6 (S62 precondition, decisions of S70-S73, the Convex check) and §4 (two rows); `docs/04` §9.1 rule 2 (the Docker `ADD` check, archive naming).

### Decisions and feedback items
- S02, S09, S15 and S55 defaults applied; S62 requirement implemented and added to docs/07 §2.6.
- Added S70 (precondition codes: a directory that differs from its `dirHash` is `build_stale`, exit 10), S71 (local target: key, overlap refusal, staged copy, `baseImage: null`, dry-run summary, Git Bash `/c/…` paths on win32), S72 (Fly target: exact commands, `convex deploy --codegen disable`, `fly` then `flyctl`, `fly.toml` checked before step 1, `--dry-run` runs no step, `snapshot.tar` deleted after a successful deploy, one 15 s health request), S73 (output, `--json` document, `push-state.json` schema), each with its default applied and recorded in docs/07.

### Deviations
- The Verification command `test -- push` ran the whole CLI suite (as in task 11); it is now `test push`.
- Docker `ADD` check (docs/04 §9.1 rule 2): it holds, no fallback needed. `/snapshot` itself is created `0755` root-owned by `ADD` (an archive root entry does not change it), so docs/06 §7 "directories `0555`" is true for every directory below it only; see follow-ups.

### Verification
- Container: `test push` 4 files, 34 tests; `pnpm build` passes. Baseline: lint (biome, dependency check), typecheck, test (shared 270, state 259, cli 463, service 1, widget 1), build pass.
- Windows host, natively: `test/push` and `test/contract.test.ts`, 39 tests, pass.
- Host (after `pnpm install --frozen-lockfile && pnpm build`), owner workspace R5: `push --target "local:$PWD/snapshot"` exit 0 (3 projects `new`, 809 files, 7.6 MiB); `snapshot/` holds `index.md manifest.json profile projects`, its tree hash equals the built one and it validates; `git status --porcelain snapshot` lists nothing; a second push prints `nothing to push` (exit 0); PowerShell `--force` push to the same target (same key `local:C:\Users\…\snapshot`) exit 0, no staging directory left. No request was made (`ASKFOLIO_PUBLIC_URL` set by `.env.backlog`).
- Host: `push --target fly:redacted-fly-app --dry-run` exit 0: plan, `Packaging snapshot.tar… 8.2 MiB`, outgoing directory kept, no `docker`, `fly`, Convex or health call; two dry runs gave the same `tarSha256`. No Fly command was run; nothing on Fly was touched.
- Cross-platform: the fixture snapshot archive is byte-identical on win32 and linux (same SHA-256, 29,696 bytes).
- Docker `ADD` (host, test owner image built from a dry-run outgoing directory with `--base-image` set to a local `askfolio-dev` image, then removed): 809 files, every file `0444`, every directory below `/snapshot` `0555`, all `root:root`; `touch` and `rm` as `node` refused; the two labels present.
- Convex, development deployment R8 only (container, `CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_DEV_DEPLOY_KEY"` for that one command): `convex deploy --codegen disable --dry-run` from `packages/state` bundled, type-checked and diffed the functions, "Would have deployed", exit 0; `_generated/` unchanged. Nothing was deployed.

### Follow-ups
- Task 25: the generic image (`deploy/Dockerfile`) may create `/snapshot` with mode `0555` before the owner image's `ADD` (to check that `ADD` keeps an existing directory's mode), so `/snapshot` itself matches docs/06 §7 exactly; it is root-owned `0755` otherwise, which the non-root service user cannot write.
- Task 25: verify a real `convex deploy` from an installed (packed) `@askfolio/cli` with `@askfolio/state` shipping `convex/` and `src/` (docs/07 §2.6 "Not verified yet"), and the real `fly deploy` argument array.
- The owner workspace keeps the two dry-run outgoing directories of the verification under `.askfolio/outgoing/`; the owner may delete them.

### Review
The independent review approved with fixes, all minor; it confirmed that no secret is read or printed, rule 8 in the real archive, rule 15 (only `deployImage` is Fly-specific), the Convex-before-Fly order, and the `/snapshot` `0755` deferral to task 25. The four findings were accepted and fixed: a `local:` target reports `nothing to push` only while `<dir>/manifest.json` hashes to the recorded `manifestSha256` (an emptied or deleted directory is pushed again); the `fly.toml` check runs before packaging, so `--dry-run` with a missing `--fly-config` fails with exit 9; the local copy is staged inside `<dir>` (`.askfolio-staging-<hex>`, tolerated by the refusal check, removed by the next push), so no move crosses a mount point, with `manifest.json` still moved last; docs/04 §9.1 says `snapshot.tar` is deleted after a successful deploy. Docs/07 §2.6 and S71, S72 updated. Five tests added (emptied and deleted target, dry run without `fly.toml`, a simulated EXDEV mount point, a failing move followed by a recovering push, a leftover staging directory). After the fixes: container baseline lint, typecheck, test (shared 270, state 259, cli 468, service 1, widget 1) and build pass; `test push` 39 tests; Windows host natively `test/push` and `test/contract.test.ts`, 44 tests, pass; host `push --target local:` of the owner workspace still prints `nothing to push` (exit 0).
