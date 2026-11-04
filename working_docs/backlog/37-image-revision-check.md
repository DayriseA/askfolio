# 37 — Generic image revision check in `push`
**Status:** done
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

### Decisions (recorded as "Decision (this document)" in `docs/07` §2.6 step 1)
- **Equality rule.** Exact string equality between the image's `org.opencontainers.image.revision` label and the CLI's recorded revision, after the existing version check; both refusals are `version_mismatch` (exit 10). No prefix and no ancestry match: the operator builds the CLI and the image from one commit of one checkout. The refusal names both revisions and prints the command: `pnpm install --frozen-lockfile && pnpm build && docker build -f deploy/Dockerfile --build-arg REVISION="$(git rev-parse HEAD)" -t <ref> .`.
- **Dirty tree.** The CLI records `<sha>-dirty` when `git status --porcelain` lists anything (untracked files included). The image argument is a bare commit, so a dirty CLI matches no image and `push` refuses, with `(built from uncommitted changes)` in the message. Uncommitted changes cannot be identified on either side, so the rule is "commit, then build both again". After the review, a `-dirty` revision on either side is refused even when both are equal.
- **Fallback.** `scripts/embed-revision.mjs` (run by `pnpm build` after `embed-guide.mjs`) writes `dist/revision.json` from: `REVISION` when set and not empty; else `git rev-parse HEAD` (plus `-dirty`); else `unknown`, with a warning on stderr. `push` treats `unknown`, a missing label and an empty label as missing revisions and refuses them. A CLI run from `src/` (the tests) has no `dist/revision.json` and reads `unknown`. The tests inject the revision (`PushServices.cliRevision`), so they do not depend on git or on a build. After the review, git counts only when `git rev-parse --show-toplevel` is the workspace root (`packages/cli/scripts/../../..`), so a copy of the sources inside another repository records `unknown` rather than the enclosing commit.
- **Dockerfile.** `ARG REVISION=""` and `LABEL org.opencontainers.image.revision="${REVISION}"` come last in the runtime stage, so a new commit rebuilds no layer. The image content is unchanged, and nothing in it runs git (rule 3).
- **Dry run.** `--dry-run` with `fly:` now runs the step 1 check (one read-only `docker image inspect`) and prints `Base image <ref>: version …, revision …, created …`. A failing check fails the dry run as it would fail the push, so a stale image shows before the owner approves. It still runs no flyctl, Convex CLI or health request. This supersedes "works before the generic image exists" (`docs/07` §2.6, `docs/12` §8 step 2 and §11 updated). The inspect format is now `{"labels":{{json .Config.Labels}},"created":{{json .Created}}}`. `--json` gains `baseImageRevision` and `baseImageCreated`, `null` when not inspected.
- **Nothing to push (review finding 2).** `push-state.json` entries of `fly:` targets record `baseImageRevision` (optional, so older files stay valid), and the plan compares it. The base image check now runs for `fly:` after the `fly.toml` check and before the plan, so it also runs before packaging. An image rebuilt from a new commit is therefore something to push, with the line `  base image revision changed since the last push (<previous> → <revision>)`. An entry without the field counts as different, so the first push after this change is never empty. A failing step 1 leaves no outgoing directory. `docs/07` §1.4, §2.6 and S72, S73 of `00-spec-feedback.md` are updated.
- Docs: `docs/07` §2.6 (step 1, dry run, plan, `--json`), §3.1 step 8, §3.7 step 1, §4 `version_mismatch` row, sample output; `docs/12` §8 steps 1, 2 and 4 and the `nothing to push` paragraph, §9 exit-10 row, §11 "A dry run is not a deploy"; `deploy/Dockerfile` header.

### Tests added
- `packages/cli/test/push/fly.test.ts`: the new inspect format and the `Base image` line on a full push; a revision from another commit (exit 10, exact message, only `docker` run, nothing recorded); a missing, empty or blank revision label; a CLI revision of `unknown` (refused even against an image labelled `unknown`) and a `-dirty` CLI; the dry run runs `docker` only, prints the revision and creation time (human and `--json`), and fails with exit 10 on a stale image.
- After the review, `fly.test.ts` also covers: the same snapshot with a new revision gives a plan, the revision-changed line, a full push, and the new revision recorded; the same snapshot and revision give `nothing to push` after the inspect alone; a state entry without `baseImageRevision` gives a plan (`not recorded → …`); a `-dirty` revision on both sides is refused; a failing step 1 writes no outgoing directory. `revision.test.ts` also covers an enclosing repository (`unknown`), the workspace root's own repository (its HEAD), and an untracked file (`-dirty`).
- `packages/cli/test/revision.test.ts`: the script records a trimmed `REVISION`; without git on `PATH` and without `REVISION` it records `unknown` with a warning; `readRevision` reads a missing, unparsable, empty or non-string file as `unknown`.
- `packages/service/test/image.test.ts`: the final stage declares `REVISION` and only the revision label follows it; no global `REVISION` argument.
- Container baseline `pnpm lint && pnpm typecheck && pnpm test && pnpm build`: pass. Tests: shared 312, state 273, widget 219, cli 698 (692 before), service 818 (817 before). The container build recorded the commit with `-dirty` before the commit (expected) and is clean after it (`git status --porcelain` empty in the container).
- After the review fixes: container baseline pass. Tests: shared 312, state 273, widget 219, cli 701, service 818.

### Host check (2026-11-04, commit `d9f27b7`)
- `pnpm install --frozen-lockfile && pnpm build`: exit 0; `packages/cli/dist/revision.json` = `{"revision":"d9f27b7fa319561a6888959386833ca611f1fc28"}`. `askfolio guide` equals `docs/12` (`cmp`).
- `docker build -f deploy/Dockerfile --build-arg REVISION="$(git rev-parse HEAD)" -t askfolio:0.1.0 .`: exit 0, image `sha256:d3c7346bb944…`, label `org.opencontainers.image.revision` = `d9f27b7fa319561a6888959386833ca611f1fc28`, created `2026-11-04T19:43:39.815595306Z`. `askfolio:0.1.0` on the host is now this image.
- `push --target fly:$BACKLOG_FLY_APP --workspace $BACKLOG_OWNER_WORKSPACE --dry-run`, no deploy key in the environment: `nothing to push` (the snapshot and the image reference equal the task 35 push), so no inspect. With `--dry-run --force`: `Base image askfolio:0.1.0: version 0.1.0, revision d9f27b7fa319561a6888959386833ca611f1fc28, created 2026-11-04T19:43:39.815595306Z`, then `dry run: …\outgoing\20261104T194413Z-af5abb58 kept for inspection; nothing deployed`, exit 0.
- Refusal: a throwaway `askfolio-norev:0.1.0` built without the build argument, `--dry-run --force --base-image askfolio-norev:0.1.0`, exit 10: `base image askfolio-norev:0.1.0 is revision unknown (no org.opencontainers.image.revision label), askfolio is revision d9f27b7fa319561a6888959386833ca611f1fc28: build both from one commit, with no uncommitted change, in the Askfolio checkout: pnpm install --frozen-lockfile && pnpm build && docker build -f deploy/Dockerfile --build-arg REVISION="$(git rev-parse HEAD)" -t askfolio-norev:0.1.0 .`. The tag was removed afterwards.
- No paid call, no eval, no `fly` write, no Convex command.

### Host check after the review fixes (commit `f7be579`)
- `pnpm build`: exit 0; `dist/revision.json` = `f7be5793a50d20ee9865631b345c182ea616ec5e`; `askfolio guide` equals `docs/12` (`cmp`).
- Plain `push --target fly:$BACKLOG_FLY_APP --workspace $BACKLOG_OWNER_WORKSPACE --dry-run` (no `--force`, no deploy key) against the `d9f27b7` image: exit 10, `version_mismatch`: `base image askfolio:0.1.0 is revision d9f27b7fa319561a6888959386833ca611f1fc28, askfolio is revision f7be5793a50d20ee9865631b345c182ea616ec5e: build both from one commit, …`. This is the expected refusal of an image built from another commit. No outgoing directory was written.
- I rebuilt `askfolio:0.1.0` at `f7be579` (`--build-arg REVISION="$(git rev-parse HEAD)"`): image `sha256:f1fc37d3bd30…`, created `2026-11-04T19:58:21.653938375Z`. The same plain dry run then exits 0. The state file lacks the revision, so it shows a plan instead of `nothing to push`:
  ```
  Target fly:redacted-fly-app   base image askfolio:0.1.0   snapshot 20261104T181159Z
    unchanged  checkout-surge
    unchanged  repos-backup
    unchanged  hg-poc
  Base image askfolio:0.1.0: version 0.1.0, revision f7be5793a50d20ee9865631b345c182ea616ec5e, created 2026-11-04T19:58:21.653938375Z
    base image revision changed since the last push (not recorded → f7be5793a50d20ee9865631b345c182ea616ec5e)
  Packaging snapshot.tar… 8.2 MiB
  dry run: …\outgoing\20261104T195836Z-6800574b kept for inspection; nothing deployed
  ```
- Clean-up: the throwaway `askfolio-norev:0.1.0` was removed earlier. I removed the three outgoing directories my dry runs wrote (`20261104T194413Z-af5abb58`, `20261104T194427Z-d22c2a44`, `20261104T195836Z-6800574b`); none is referenced by `push-state.json`. I left `20261104T195032Z-*`, `195034Z-*` and `195036Z-*`, which I did not create. `askfolio:0.1.0` on the host is the `f7be579` image. The notes commit after it moves HEAD, so rebuild both at the merge commit before the next production push.

### Residual risk
- Fixed after the review: `nothing to push` now compares the base image revision too (see "Nothing to push" above).
- An image built from a dirty tree with `REVISION=$(git rev-parse HEAD)` carries the clean commit. Only the CLI side can detect uncommitted changes, so the docs require no uncommitted change for both.
- A `REVISION` variable left in the build environment overrides git. A wrong value can only cause a refusal, never acceptance of a stale image, unless the image carries the same wrong value.
- Images built before this task have no revision label at all, and a build of the current Dockerfile without the build argument has an empty one. `push` refuses both until the image is rebuilt with `REVISION`. The host's `askfolio:local` (compose, built before this task) has no revision label; `push` never uses it.


### Review
The independent review approved with seven fixes, all applied in `f7be579`:
1. S72 in `00-spec-feedback.md` notes that task 37 supersedes it (new inspect format, the dry run runs the inspect); S73 notes the new `push-state.json` field and `--json` fields.
2. `nothing to push` also compares the base image revision recorded in `push-state.json` (`baseImageRevision`, optional). For `fly:` the inspect runs before the plan. Tests and docs (`docs/07` §1.4, §2.6, `docs/12` §8) are updated.
3. A `-dirty` revision on either side is refused, even when both are equal. The test labels the fake image `-dirty`.
4. `embed-revision.mjs` records `unknown` unless the top of the git work tree is the workspace root. It is tested with an enclosing repository.
5. These notes now give the exact labels: `askfolio:local` has none, and a build without the argument has an empty one; both are refused.
6. The redundant `args[3]` assertion is removed.
7. `docs/12` §3.1 says "PowerShell 7" (the `&&` chains do not work in Windows PowerShell 5.1); `askfolio guide` was rebuilt and still equals `docs/12`.