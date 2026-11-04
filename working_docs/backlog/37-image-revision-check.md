# 37 — Generic image revision check in `push`
**Status:** in-progress
**Depends on:** 35
**Human required:** no
**Size:** S
## Goal
`push --target fly` cannot ship an owner image built on a stale generic image. Today it only compares the `org.opencontainers.image.version` label with the CLI version (`packages/cli/src/push/target-fly.ts`). In task 35 the host's `askfolio:0.1.0` dated from task 28, before `system-v2` and the 28c fix, and `push` would have accepted it.
## Governing documents
- `docs/07-maintainer-cli.md` §2.6 (step 1), §3.1
- `docs/12-operator-guide.md` §8 (precondition on the generic image)
- `AGENTS.md` rule 3 (no git in the service or the generic image)
## Scope
### In
- `deploy/Dockerfile` takes the git commit as a build argument and sets `org.opencontainers.image.revision`. The build command of the docs passes it, for example `--build-arg REVISION=$(git rev-parse HEAD)`. The image runs no git (rule 3).
- The CLI dist records the same revision at build time (an embedded constant, as the guide embedding of task 34).
- `push` refuses a base image whose revision is missing or differs from the CLI's, with `version_mismatch` (exit 10) and a message naming both revisions and the build command. `--dry-run` prints the image's revision and creation time.
- `docs/07` §2.6, `docs/12` §8 and §9 (the exit 10 row) updated in the same change.
- Tests with a stubbed `docker image inspect`: a match, a mismatch, a missing label, and the dry-run line.
### Out (explicitly deferred to which task)
- Any change to what the image contains.
## Deliverables
- The Dockerfile, CLI and doc changes and their tests.
## Acceptance criteria
1. A generic image built from another commit is refused before anything is deployed.
2. `--dry-run` shows the image's revision and creation time.
3. Baseline lint, typecheck, test and build pass; `askfolio guide` still equals `docs/12`.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
docker build -f deploy/Dockerfile --build-arg REVISION="$(git rev-parse HEAD)" -t askfolio:0.1.0 .   # on the host
node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE" --dry-run   # on the host, no deploy
```
## Notes for the implementer
- Git on the repository does not work inside the container in a worktree (`AGENTS.md`, development environment). The build-time revision of the CLI dist therefore needs a fallback, for example a `REVISION` environment variable, else `unknown`, which `push` treats as a missing revision.
## Execution notes
