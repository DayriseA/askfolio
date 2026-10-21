# 10 — CLI push: owner image, local target, Convex and Fly deploy
**Status:** todo
**Depends on:** 09, 04b
**Human required:** no
**Size:** L
## Goal
`askfolio push --target (local:<dir> | fly:<app>) [--dry-run] [--force] [--base-image <ref>] [--fly-config <path>]` implements `docs/07-maintainer-cli.md` §2.6: preconditions, validation, the informational plan against `push-state.json`, the reproducible `snapshot.tar` with the generated owner Dockerfile and `push.json` of `docs/04-snapshot-and-manifest.md` §9.1, the `local:` target (a validated copy into a directory that docker compose mounts read-only), and the `fly:` target (base image version check, Convex functions deployed from the bundled `@askfolio/state` package, then `fly deploy --local-only` of the owner image, then the health check). The `local:` target is verified for real, natively on Windows (S02) and in the container; the `fly:` target is implemented and tested against fake `docker`, Convex CLI and `fly` runners (real use in task 20). There are no host-side commands: `snapshot apply`, `snapshot list` and `snapshot rollback` do not exist (D20).
## Governing documents
- `docs/07-maintainer-cli.md` §2.6 (push: preconditions, plan, packaging, targets, steps 1-4 of the Fly target, output, exit codes, command reference), §1.2 (exit codes 8, 9, 10: `deploy_failed`, `version_mismatch`, `target_not_snapshot`), §1.3 (environment: Docker, flyctl, `CONVEX_DEPLOY_KEY` never read by `askfolio`), §1.4 (`push-state.json` fields), §3.1 steps 5-9, §3.7, §3.8 (rollback with `--force`), §4 (troubleshooting rows)
- `docs/04-snapshot-and-manifest.md` §9.1 (packaging rules 1-6), §9.2 (local target), §3.3 (validation)
- `docs/02-architecture.md` §5.3 (snapshot in the service image), §10 (build and ship flow), §11 (owner's machine ↔ host boundary)
- `docs/05-agent-runtime.md` §8.3 (functions deployed before the image, backward compatible)
- `docs/10-configuration-reference.md` §3 (`ASKFOLIO_PUBLIC_URL`), §4 (owner-side `CONVEX_DEPLOY_KEY`), §6 (compose mount of `../snapshot`)
- `docs/decisions/D20-snapshot-shipped-in-owner-image.md`, `D21-stateless-fly-machine-without-volume.md`, `D22-convex-state-store.md`
- `AGENTS.md` rules 3, 8 and 15 (the only Fly-specific code path is the image deploy step), "State store" bullet
- `00-spec-feedback.md` S02 (Windows), S09 (tar library), S15 (local target, changed by D20), S36 (superseded by D20), S55 (running the Convex CLI from the installed package)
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
- Output and `--json` as in §2.6; `@askfolio/cli` gains the dependency `@askfolio/state: workspace:*` (allowed by `AGENTS.md`, `cli` uses it only to locate the Convex functions here and for `log export` in 10a).
### Out (explicitly deferred to which task)
- The generic image (`deploy/Dockerfile` with its OCI version label), a real Convex production deploy, a real `fly deploy`, `fly.toml` and Fly secrets: 20.
- `log export`: 10a.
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
node scripts/container.mjs -c 'pnpm --filter @askfolio/cli test -- push && pnpm build'
pnpm install --frozen-lockfile && pnpm build                                                    # on the host (S02)
set -a; . ./.env.backlog; set +a                                                                # on the host
node packages/cli/dist/bin.js push --target "local:$PWD/snapshot" --workspace "$BACKLOG_OWNER_WORKSPACE"; echo "exit=$?"   # 0, on the host
ls snapshot; git status --porcelain snapshot                                                    # manifest.json index.md profile projects; nothing listed (ignored)
node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --dry-run --workspace "$BACKLOG_OWNER_WORKSPACE"; echo "exit=$?"   # plan and size, deploys nothing, on the host
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test'
```
## Notes for the implementer
- S55 default: resolve the package directory with `import.meta.resolve("@askfolio/state/package.json")` and run the `convex` binary of that package's own dependency with `process.execPath` and an argument array (no shell, no `npx` download); add `--yes` only if the installed Convex CLI prompts without it. `docs/07` §2.6 marks "the Convex CLI deploys correctly from an installed `@askfolio/state` package directory" as not verified: here, check that the resolved directory contains `convex/` and that `<convex bin> --version` runs from it (no network, no key); the real deploy is verified in task 20.
- The CLI deploys the Convex functions of its own version, hence the `version_mismatch` check against the base image label (`docs/04` §9.1 rule 4). Read the CLI version from its `package.json`, once.
- Docker's `ADD` of a local tar keeps the archive's modes and ownership (`docs/04` §9.1 rule 2, to check against the Docker documentation): if it does not, use the documented fallback and record it as a follow-up for task 20, which builds the first real owner image.
- S15 as changed by D20: the local target in development is `<askfolio checkout>/snapshot`, gitignored (`/snapshot/`, task 02b), mounted read-only by `deploy/docker-compose.yml` (`../snapshot:/snapshot:ro`).
- S36 is superseded: `fly deploy` restarts the machine whatever its state; no wake-up call is needed before the deploy.
- `.env.backlog` holds `ASKFOLIO_PUBLIC_URL`: `push --target local:` must not call it, and `--dry-run` must not either.
- The Fly target runs only on the host (Docker, flyctl, owner workspace); its tests use fake runners and run in the container.
- If the session runs out, split the Fly target (criteria 5-7) into a follow-up task file inserted right after this one, before 10a.
## Execution notes
