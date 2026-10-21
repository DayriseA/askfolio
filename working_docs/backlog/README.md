# Askfolio V1 implementation backlog

Sequential backlog that turns the specification in `docs/` into the V1 implementation defined by the checklist of `docs/11-roadmap.md`. It is written for autonomous AI coding agents executing one task per working session, mostly without a human present. Two tasks need a human by design: 02 (readiness: accounts, keys, tools, owner content) and 19a (production readiness: production allowed origins and Turnstile keys, right before the Fly deployment of task 20). Task 02b (the architecture revision of D20-D23) needed the owner for its decisions. Tasks 03 to 19 and 20 to 22 run without a human.

Sources of truth, in order: `docs/02-architecture.md`, the owning document of the area (`docs/02-architecture.md` §13), the decision records in `docs/decisions/`, `AGENTS.md`. This backlog never overrides them; when a task file and a document disagree, the document wins and the task file is fixed.

`00-spec-feedback.md` lists every question the documentation leaves open, with the default each task applies when nobody answers.

## How an agent uses this backlog

1. Open this README. Pick the **first** row of the sequence table whose status is `todo` and whose dependencies are all `done`. If the first `todo` row has a dependency that is not `done`, stop: do not skip ahead.
2. Create the task branch from an up-to-date `dev`: `git switch dev && git pull --ff-only && git switch -c backlog/NN-<slug>` (the slug of the task file name). Set the status to `in-progress` in the table below and in the task file header.
3. Read `AGENTS.md`, then every document listed under "Governing documents" of the task, then the items of `00-spec-feedback.md` the task cites (and their answers, if the human filled them).
4. Do the work described under "Scope / In" and "Deliverables". Nothing from "Scope / Out".
5. Run every command under "Verification", from the repository root. All must succeed and show what the task says. Then run the baseline: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`.
6. Fill "Execution notes" in the task file: what was done, decisions taken with the feedback item they apply (`S07 default applied`), deviations, verification output summary, follow-ups.
7. Set the status to `done` in the task file and in the table.
8. Commit everything (code, task file, this README) on the task branch as one Conventional Commit, or a small series, ending the subject with the task id, for example `feat(service): add health endpoint and snapshot loading [task 11]`.
9. Stop. One task per working session. The task is merged into `dev` only after validation (see "Branching convention"); the next task starts from `dev` once that merge is done.

## Working rules

- Tasks are strictly sequential unless a task says otherwise. Never start a task whose dependencies are not `done`, and never work on two tasks at once.
- Never change `docs/` except to fix a verified error or to record a "Decision (this document):" that a task explicitly asks for. If a contract changes (API, schema, SSE event, tool, configuration variable, snapshot or image layout, state store operation or Convex function, CLI command), update the owning document in the same commit; if `docs/02-architecture.md` changes or a decision is reversed, add a record in `docs/decisions/` (`D24`, `D25`, …) first, as `AGENTS.md` requires.
- Never widen a task's scope. Extra work discovered on the way becomes a new task file (`NNa-<slug>.md`, inserted after the current task in the table, status `todo`), not part of the current commit.
- If blocked (a failing external dependency, a contradiction with no default in `00-spec-feedback.md`, a secret finding in the owner's content, a missing resource from task 02): write the blocker in "Execution notes", set the status to `blocked` in both places, commit, and stop. Never guess on a contract.
- `working_docs/` is temporary work material (plans, notes, this backlog); `docs/` is the persistent specification. Nothing in `working_docs/` is a contract.
- Never commit secrets or local material: `.env`, `.env.backlog`, `deploy/fly.toml`, `snapshot/` (local target of `askfolio push`), `data/`, `packages/state/.env.local`, `examples/portfolio-demo/assets/`, the owner's workspace (including its `fly.toml`). `git status --porcelain` is checked before every commit.
- Automated tests never call a real LLM provider, the Decisions API, Cloudflare or a real Convex deployment (`AGENTS.md`): they use the mock model, stubbed clients, `MemoryStateStore` and `convex-test`. Live calls happen only in the "Verification" commands that say so, with the resources of task 02; live Convex calls use the development deployment of R8, except the production deployment in task 20.
- Convex deploy keys are never exported by `.env` or `.env.backlog`. A command that needs one sets `CONVEX_DEPLOY_KEY` for that command only: `CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_DEV_DEPLOY_KEY"` for the development deployment (04b onward), `CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY"` for `askfolio push --target fly` in task 20 only. No task deploys Convex functions to production except through `push` in task 20.
- Shell: commands are written for bash and run from the repository root inside the development container (S01, `AGENTS.md` "Development environment", task 02a): `node scripts/container.mjs <command>`, with `-c '<script>'` or a script on stdin for compound commands and Verification blocks. The Convex CLI with the development deploy key (`pnpm --filter @askfolio/state exec convex …`) runs in the container too. Run on the host instead (the container has no docker, no flyctl, no owner credentials and no Windows paths): git; `node working_docs/backlog/readiness/check.mjs` (02, 19a); every `docker`, `docker compose` and `fly`/`flyctl` command, including `askfolio push --target fly` (20-22); every command that uses `$BACKLOG_OWNER_WORKSPACE` or the owner's git credentials (09, 10, 17, 20, 21, 22); the S02 Windows CLI checks (05, 06, 10, 10a, 21, 22). Host-side CLI runs need their own `pnpm install --frozen-lockfile && pnpm build` on the host first (the host has separate `node_modules`). Load configuration with `set -a; . ./.env; . ./.env.backlog; set +a` where the command runs. POSIX-dependent tests use `os.tmpdir()`, never the repository.

## External resources (provided in tasks 02 and 19a)

Task 02 provides every resource except the production ones: the R3 production part and R6 depend on the portfolio's domain and are provided in task 19a, right before task 20, the first task that uses them. Task 19a also re-checks R4 and R8. The checklist is `readiness/checklist.md` (its "Part 19a" for task 19a), and `readiness/check.mjs` verifies the resources (default groups for task 02, opt-in group `prod` for task 19a).

| Id | Resource | Lives in | Provided in | First used by |
|---|---|---|---|---|
| R1 | LLM key for the OpenAI-compatible endpoint (`ASKFOLIO_LLM_*`) | `.env` | 02 | 09 |
| R2 | OpenAI key for the Decisions API (`ASKFOLIO_JUDGE_API_KEY`) | `.env` | 02 | 15 |
| R3 | Cloudflare Turnstile: documented test keys (local part) | `.env` | 02 | 12 |
| R3 | Cloudflare Turnstile production site key and secret (production part) | `.env.backlog` | 19a | 20 |
| R4 | Fly.io account, `flyctl` logged in, app created **without volume** (D21) and without machine (task 20's first deploy creates it), primary region `cdg`, region expression `cdg,eu` | flyctl login state, `.env.backlog` | 02 (re-checked in 19a) | 20 |
| R5 | Owner workspace: `askfolio.yaml`, `profile/PROFILE.md`, 2-3 real repositories of different tiers, sample job offers | outside the repository, path in `.env.backlog` | 02 | 09 |
| R6 | Production allowed origins | `.env.backlog` | 19a | 20 |
| R7 | Local tools: Node 26, pnpm, git, Docker with compose, ripgrep, flyctl, optional gitleaks and trufflehog | the machine | 01 (checked in 02) | 01 |
| R8 | Convex (D22): Free plan account, project in `aws-eu-west-1`; production deployment with its deploy key and state secret; development deployment with its deploy key and state secret; each secret set in its deployment as `ASKFOLIO_STATE_SECRET` | Convex dashboard, `.env.backlog` (`BACKLOG_CONVEX_*`, `BACKLOG_*_STATE_SECRET`) | 02 (re-checked in 19a) | 04b (development), 20 (production) |

## Sequence

| Id | Title | Depends on | Human required | Size | Status |
|---|---|---|---|---|---|
| 01 | [Monorepo scaffolding](01-monorepo-scaffolding.md) | none | no | M | done |
| 02 | [Readiness and autonomy](02-readiness-and-autonomy.md) | 01 | yes | M | blocked |
| 02a | [Development container](02a-dev-container.md) | 01 | no | S | done |
| 02b | [Architecture revision: owner image, stateless machine, Convex state (D20-D23)](02b-architecture-revision.md) | 02a | yes | L | in-progress |
| 03 | [Shared contracts and configuration schema](03-shared-contracts-and-config.md) | 02, 02a, 02b | no | L | todo |
| 04 | [Shared snapshot schemas and validator](04-shared-snapshot-schemas-and-validator.md) | 03 | no | M | todo |
| 04a | [State contract and package: `StateStore` interface, memory store, conformance suite](04a-state-package-memory-store.md) | 04 | no | L | todo |
| 04b | [Convex backend and `ConvexStateStore`](04b-convex-backend.md) | 04a | no | L | todo |
| 05 | [CLI foundation, init and project commands](05-cli-foundation-and-project-commands.md) | 04 | no | L | todo |
| 06 | [CLI files stage: fetch and filter pipeline](06-cli-files-stage.md) | 05 | no | L | todo |
| 07 | [CLI secret and personal-data scan](07-cli-secret-scan.md) | 06 | no | M | todo |
| 08 | [CLI card generation](08-cli-card-generation.md) | 07 | no | L | todo |
| 09 | [CLI build orchestration](09-cli-build-orchestration.md) | 08 | no | M | todo |
| 10 | [CLI push: owner image, local target, Convex and Fly deploy](10-cli-push-owner-image.md) | 09, 04b | no | L | todo |
| 10a | [CLI log export from the state store](10a-cli-log-export.md) | 10 | no | S | todo |
| 11 | [Service skeleton: HTTP, CORS, health, snapshot loading](11-service-skeleton.md) | 10a | no | L | todo |
| 12 | [Service state wiring: store selection, IP hashing, sessions, Turnstile, budget](12-service-sessions-quotas-budget.md) | 11 | no | L | todo |
| 12a | [Degraded mode: store switch, counter cache, degraded budget, recovery](12a-degraded-mode.md) | 12 | no | M | todo |
| 13 | [Agent tools over the scope view](13-agent-tools-scope-view.md) | 11 | no | M | todo |
| 14 | [Agent runtime: prompt, LLM client, tool loop](14-agent-runtime-loop.md) | 13 | no | M | todo |
| 15 | [Validation layer: pre-check, judge, rewrite loop](15-validation-layer.md) | 14 | no | M | todo |
| 16 | [Chat endpoint and SSE protocol](16-chat-endpoint-sse.md) | 12a, 15 | no | L | todo |
| 17 | [Job-offer analysis and PDF worker](17-job-offer-analysis.md) | 16 | no | L | todo |
| 18 | [Widget core: element, session, chat stream](18-widget-core-chat.md) | 16 | no | L | todo |
| 19 | [Widget job-offer view, accessibility, demo page](19-widget-job-offer-a11y-demo.md) | 17, 18 | no | M | todo |
| 19a | [Production readiness](19a-production-readiness.md) | 19 | yes | S | todo |
| 20 | [Generic image, compose, Convex and Fly production deployment](20-deploy-docker-fly.md) | 19a | no | L | todo |
| 21 | [Eval command and built-in cases](21-eval-command.md) | 20 | no | M | todo |
| 22 | [End-to-end local run and acceptance checklist](22-e2e-acceptance.md) | 21 | no | M | todo |

Sizes: S fits easily in one session; M is one full session; L is one long session and the task file lists what may be split off as `NNa` if the session runs out.

Task 02b (architecture revision, decisions D20-D23) re-cut the backlog: new tasks 04a and 04b (the `@askfolio/state` package and the Convex backend, before anything uses them), 10a (`log export`, now reading Convex) and 12a (degraded mode, split from the old task 12); task 10 renamed, its file renamed from `10-cli-snapshot-apply-and-push.md` to `10-cli-push-owner-image.md`. The volume, SQLite, `snapshot apply|list|rollback`, the hot swap and the CLI in the service image left every task.

## Branching convention

- `dev` is the integration branch of the backlog. `main` keeps the reviewed specification and receives `dev` only at review points the human chooses.
- One temporary branch per task, `backlog/NN-<slug>` (for example `backlog/11-service-skeleton`), created from an up-to-date `dev`. All the work of the task is committed there, each commit subject ending with `[task NN]`. The status change in this README and the execution notes are part of the task's last commit.
- A task is merged into `dev` only when it is finished and validated: every "Verification" command and the baseline pass, an independent reviewer (a separate agent that did not write the change) reviewed the diff against the task and its governing documents, and the supervising agent arbitrated the findings: each finding is fixed on the task branch or rejected with a reason in "Execution notes". This double review is sufficient for tasks marked "Human required: no"; for a task marked "Human required: yes", the human also validates. Merge with `git merge --no-ff backlog/NN-<slug>` so that each task stays one revertible unit, then delete the task branch.
- A blocked task stays on its branch, unmerged, until it is unblocked; the next task does not start (tasks are sequential).
- No rebase or force-push on `dev` or `main`. A merged task that must be undone is reverted on `dev` with `git revert -m 1 <merge commit>`, and its status goes back to `todo`.
- The human merges `dev` into `main` after reviewing task 22's acceptance checklist, or at intermediate review points they choose (natural points: after 10, after 19).

Rationale: `main` keeps the reviewed specification stable while the backlog runs; a branch per task isolates unfinished or unvalidated work from `dev`, and a `--no-ff` merge keeps each validated task one reviewable, revertible unit; there is no CI in V1 (D8, `AGENTS.md`), so the branch history and the per-task verification are the review trail.

History: task 01 was committed directly on `dev` (the planned single branch `backlog/v1` was never created); the per-task branches apply from task 02 on.
