# 66 — The repository's checks run on every pull request and on every push to `dev` and `main`
**Status:** in-progress
**Depends on:** 65
**Human required:** yes (the owner's decision of 2026-12-04; the owner's go for one pull request opened from the task's branch, which is how the workflow is seen running before the merge)
**Size:** S
## Goal
The checks of this repository (lint, type check, tests, build) run on the contributor's machine before a commit, and nothing runs them again. `docs/11-roadmap.md` keeps "CI pipeline" in its backlog, and `AGENTS.md` says "CI: none in V1". The owner's decision of 2026-12-04: a GitHub Actions workflow runs the checks on every pull request and on every push to `dev` and `main`.

The owner works alone and rarely opens a pull request, so the gain today is small: a second run of the checks on a clean machine, and a visible state of `dev` and `main`. The reasons are ahead: the repository is going public, a pull request from someone else must be checked without trusting their machine, and checks on pull requests are what a reader expects first of a project that uses GitHub Actions.

## The owner's decisions (2026-12-04)
1. The checks run on pull requests and on pushes to `dev` and `main`.
2. The evaluation stays out: `askfolio eval` is paid and on demand (D8). No workflow holds a provider key.
3. The local checks before a commit stay the rule; the workflow confirms them, it does not replace them.
4. The backlog's way of merging (a local `--no-ff` merge of the task's branch, pushed to `dev`) is unchanged: no branch protection that would require a pull request.

## Governing documents
- D8 (the evaluation is never part of a pipeline), D32 (task 65: the limits every workflow of this repository keeps), `docs/11-roadmap.md` section 1 (workspace tooling, "No CI in V1") and section 4 (the backlog item "CI pipeline"), section 5 (the rejected "test battery in CI")
- `AGENTS.md` ("CI: none in V1", "Development environment", the checks before a commit, rule on tests that never call a real provider); `docs/06-security-and-abuse.md` section 13; `docs/07-maintainer-cli.md` section 2 (`eval`: "there is no CI in V1"); `working_docs/backlog/README.md` (the branching convention's rationale: "there is no CI in V1")
## Scope
### In
- **`.github/workflows/checks.yml`.**
  - Triggers: `pull_request`, and `push` to `dev` and `main`. Never `pull_request_target`: a pull request from a fork must run with a read-only token and no secret.
  - A job that runs what a contributor runs: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, in the development container through `node scripts/container.mjs`, so that a green run means what a green local run means; unless you measure a reason against it (say which you chose, why, and how long a run takes).
  - A job that builds the generic image (`docker build -f deploy/Dockerfile`), not pushed anywhere: it is the roadmap item's "image build", and it is where a version that differs between the packages and the Dockerfile fails.
  - `permissions: contents: read` and nothing else. No secret. Third-party actions pinned by full commit SHA with the version in a comment. A newer run of the same branch or pull request cancels the older one (`concurrency`). A time limit on each job.
- **The documents that say there is no CI**: `AGENTS.md` (the "CI" line: what runs, when, that the local checks stay the rule before a commit, and that `askfolio eval` is never part of a pipeline), `docs/06` section 13, `docs/07` (`eval`), `docs/11` (the tooling line of section 1; the backlog item "CI pipeline": the checks and the image build are done, automated snapshot builds stay in the backlog), `working_docs/backlog/README.md` (the rationale of the branching convention: the per-task verification and the independent review stay the review trail; the workflow adds a run on a clean machine). Search the repository for the others.
- **`README.md`**: the workflow's status badge for `main`, and one line in "Status" or "Documentation" if it helps a reader.
- **A decision record only if one is needed**: this task reverses no accepted decision (D8 is about the evaluation and stays; the roadmap planned the pipeline) and does not change `docs/02-architecture.md`. If your reading differs, say so before writing one.
- **A static check of the workflow file**, as in task 65.
### Out (explicitly deferred to which task)
- `askfolio eval` in a workflow, in any form: rejected (D8, `docs/11` section 5).
- Branch protection, required checks, required reviews: the owner's settings on GitHub, not decided; the backlog's merge convention does not use pull requests.
- An updater for the pinned actions (Dependabot or other), a matrix of systems or Node versions, coverage reports, caching beyond what a run needs to stay within its time limit: not planned; the owner may ask later.
- Automated snapshot builds or deployments from a workflow: backlog (D3).
## Deliverables
- The workflow, the documents, the badge; execution notes with the first run's result and duration.
## Acceptance criteria
1. The workflow file passes the static check, requests no permission beyond `contents: read`, uses no secret, never uses `pull_request_target`, and names every third-party action by commit.
2. **A real run**, with the owner's go: a pull request opened from the task's branch to `dev` shows both jobs green. The notes give its address and the duration of each job. The task is then merged as every task is (a local `--no-ff` merge pushed to `dev`), which closes the pull request as merged.
3. The run executes the same four checks as the "Verification" command of the backlog's tasks, and a failing check fails the run (shown by reading the workflow, not by pushing a broken commit).
4. No document says the repository has no CI; `AGENTS.md` still tells a contributor to run the checks locally before a commit, and every mention of the evaluation still says it is on demand and outside any pipeline.
5. The badge of `README.md` points to this workflow on `main`. It shows no state until the workflow exists on `main`: the notes say so, and the owner's next merge of `dev` into `main` settles it.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
Then the static check of the workflow, and the pull request of criterion 2 (the supervisor's step, with the owner).
## Notes for the implementer
- Check GitHub's own documentation for every behaviour you rely on, do not write from memory: which workflow file a `pull_request` run uses (so that a new workflow runs on the pull request that adds it), the token's permissions for a pull request from a fork, how `concurrency` cancels a run, what Docker and compose a hosted runner provides. Quote the pages you used in the notes.
- The development container's image is built on each run unless it is cached; measure before adding a cache, and keep the file readable: a reader of this workflow is part of its purpose.
- The tests never call a real provider and need no network beyond installing dependencies; if one needs something a runner lacks, report it, do not skip the test.
- Push nothing and open no pull request yourself: both are the supervisor's steps, with the owner's go.
## Execution notes
