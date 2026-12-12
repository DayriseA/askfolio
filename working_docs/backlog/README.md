# Askfolio V1 implementation backlog

Sequential backlog that turned the specification in `docs/` into the V1 implementation defined by the checklist of `docs/11-roadmap.md`, and that receives the tasks opened after it. It is written for autonomous AI coding agents executing one task per working session, mostly without a human present; a task that needs the owner says so in its header ("Human required: yes"), and a production deployment always needs the owner's go-ahead, right before it runs.

Tasks 01 to 70a are done. Their task files, the acceptance reports and the readiness checklist were removed once the work was delivered; they stay in the git history.

Sources of truth, in order: `docs/02-architecture.md`, the owning document of the area (`docs/02-architecture.md` §13), the decision records in `docs/decisions/`, `AGENTS.md`. This backlog never overrides them; when a task file and a document disagree, the document wins and the task file is fixed.

`00-spec-feedback.md` lists every question the documentation leaves open, with the default each task applies when nobody answers.

## How an agent uses this backlog

1. Open this README. Pick the **first** row of the sequence table whose status is `todo` and whose dependencies are all `done`. If the first `todo` row has a dependency that is not `done`, stop: do not skip ahead. A row whose title says it is deferred is skipped until the tasks it names are done.
2. Create the task branch from an up-to-date `dev`: `git switch dev && git pull --ff-only && git switch -c backlog/NN-<slug>` (the slug of the task file name). Set the status to `in-progress` in the table below and in the task file header.
3. Read `AGENTS.md`, then every document listed under "Governing documents" of the task, then the items of `00-spec-feedback.md` the task cites (and their answers, if the human filled them).
4. Do the work described under "Scope / In" and "Deliverables". Nothing from "Scope / Out".
5. Run every command under "Verification", from the repository root. All must succeed and show what the task says. Then run the baseline: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`.
6. Fill "Execution notes" in the task file: what was done, decisions taken with the feedback item they apply (`S07 default applied`), deviations, verification output summary, follow-ups.
7. Set the status to `done` in the task file and in the table.
8. Commit everything (code, task file, this README) on the task branch as one Conventional Commit, or a small series, ending the subject with the task id, for example `feat(service): add health endpoint and snapshot loading [task 14]`.
9. Stop. One task per working session. The task is merged into `dev` only after validation (see "Branching convention"); the next task starts from `dev` once that merge is done.

## Working rules

- Tasks are strictly sequential unless a task says otherwise. Never start a task whose dependencies are not `done`, and never work on two tasks at once.
- Never change `docs/` except to fix a verified error or to record a "Decision (this document):" that a task explicitly asks for. If a contract changes (API, schema, SSE event, tool, configuration variable, snapshot or image layout, state store operation or Convex function, CLI command), update the owning document in the same commit; if a principle or a contract of `docs/02-architecture.md` changes, update the decision record it rests on in `docs/decisions/`, or add one when the change overturns a decision, as `AGENTS.md` requires.
- Never widen a task's scope. Extra work discovered on the way becomes a new task file (`NNa-<slug>.md`, inserted after the current task in the table, status `todo`), not part of the current commit.
- If blocked (a failing external dependency, a contradiction with no default in `00-spec-feedback.md`, a secret finding in the owner's content, a missing external resource): write the blocker in "Execution notes", set the status to `blocked` in both places, commit, and stop. Never guess on a contract.
- `working_docs/` is temporary work material (plans, notes, this backlog); `docs/` is the persistent specification. Nothing in `working_docs/` is a contract.
- Never commit secrets or local material: `.env`, `.env.owner`, `deploy/fly.toml`, `snapshot/` (local target of `askfolio push`), `data/`, `packages/state/.env.local`, `examples/portfolio-demo/assets/`, the owner's workspace (including its `fly.toml`). `git status --porcelain` is checked before every commit.
- Automated tests never call a real LLM provider, the Decisions API, Cloudflare or a real Convex deployment (`AGENTS.md`): they use the mock model, stubbed clients, `MemoryStateStore` and `convex-test`. Live calls happen only in the "Verification" commands that say so, with the maintainer's external resources (`deploy/OWNER-ENVIRONMENT.md`); live Convex calls use the development deployment. The production deployment receives functions only through an approved production push, and is otherwise only read (the readiness check, the export of the question log).
- Convex deploy keys are never exported by `.env` or `.env.owner`. A command that needs one sets `CONVEX_DEPLOY_KEY` for that command only: `CONVEX_DEPLOY_KEY="$OWNER_CONVEX_DEV_DEPLOY_KEY"` for the development deployment, `CONVEX_DEPLOY_KEY="$OWNER_CONVEX_PROD_DEPLOY_KEY"` for `askfolio push --target fly` only, in a task whose production push the owner approved. No task deploys Convex functions to production except through that `push`.
- Shell: commands are written for bash and run from the repository root inside the development container (S01, `AGENTS.md` "Development environment"): `node scripts/container.mjs <command>`, with `-c '<script>'` or a script on stdin for compound commands and Verification blocks. The Convex CLI with the development deploy key (`pnpm --filter @askfolio/state exec convex …`) runs in the container too. Run on the host instead (the container has no docker, no flyctl, no owner credentials and no Windows paths): git; `node scripts/readiness-check.mjs`; every `docker`, `docker compose` and `fly`/`flyctl` command, including `askfolio push --target fly`; every command that uses `$OWNER_WORKSPACE` or the owner's git credentials; the S02 Windows CLI checks. Host-side CLI runs need their own `pnpm install --frozen-lockfile && pnpm build` on the host first (the host has separate `node_modules`). Load configuration with `set -a; . ./.env; set +a` where the command runs; read the owner's identifiers with `. ./.env.owner`, without `set -a`, and pass a command only the values it needs (`deploy/OWNER-ENVIRONMENT.md`). POSIX-dependent tests use `os.tmpdir()`, never the repository.

## External resources

The accounts, keys, tools and owner content a task may need (R1 to R9), where each one lives and the script that checks them (`node scripts/readiness-check.mjs`) are described in [`deploy/OWNER-ENVIRONMENT.md`](../../deploy/OWNER-ENVIRONMENT.md).

## Sequence

| Id | Title | Depends on | Human required | Size | Status |
|---|---|---|---|---|---|

No task is open. Tasks 01 to 70a are done and their rows were removed with their files. The next task takes the id 71: add its row to this table and its file `71-<slug>.md` next to this README, with the header lines `**Status:**`, `**Depends on:**`, `**Human required:**` and `**Size:**`, then the sections "Goal", "Governing documents", "Scope" ("In" and "Out"), "Deliverables", "Acceptance criteria", "Verification", "Notes for the implementer" and "Execution notes".

Sizes: S fits easily in one session; M is one full session; L is one long session and the task file lists what may be split off as `NNa` if the session runs out.

## Branching convention

- `dev` is the integration branch of the backlog. `main` keeps the reviewed specification and receives `dev` only at review points the human chooses.
- One temporary branch per task, `backlog/NN-<slug>` (for example `backlog/14-service-skeleton`), created from an up-to-date `dev`. All the work of the task is committed there, each commit subject ending with `[task NN]`. The status change in this README and the execution notes are part of the task's last commit.
- A task is merged into `dev` only when it is finished and validated: every "Verification" command and the baseline pass, an independent reviewer (a separate agent that did not write the change) reviewed the diff against the task and its governing documents, and the supervising agent arbitrated the findings: each finding is fixed on the task branch or rejected with a reason in "Execution notes". This double review is sufficient for tasks marked "Human required: no"; for a task marked "Human required: yes", the human also validates. Merge with `git merge --no-ff backlog/NN-<slug>` so that each task stays one revertible unit, then delete the task branch.
- A blocked task stays on its branch, unmerged, until it is unblocked; the next task does not start (tasks are sequential).
- No rebase or force-push on `dev` or `main`. A merged task that must be undone is reverted on `dev` with `git revert -m 1 <merge commit>`, and its status goes back to `todo`.
- The human merges `dev` into `main` at the review points they choose, for example after a production deployment.

Rationale: `main` keeps the reviewed specification stable while the backlog runs; a branch per task isolates unfinished or unvalidated work from `dev`, and a `--no-ff` merge keeps each validated task one reviewable, revertible unit; the branch history, the per-task verification and the independent review are the review trail (the checks run locally before a commit, and the workflow `checks.yml` runs them again on a clean machine for every push to `dev` and `main` and every pull request; the evaluation is on demand and never part of a pipeline, D10).
