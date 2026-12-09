# Askfolio V1 implementation backlog

Sequential backlog that turns the specification in `docs/` into the V1 implementation defined by the checklist of `docs/11-roadmap.md`. It is written for autonomous AI coding agents executing one task per working session, mostly without a human present. Four tasks need a human by design: 02 (readiness: accounts, keys, tools, owner content), 24 (production readiness: production allowed origins and Turnstile keys, collected ahead of the production deployment), 28 (production deployment: only the owner's go-ahead, right before it runs) and 35 (the same go-ahead for the production push that closes the card-writer series, tasks 29 to 35). Tasks 03 to 23, 25 to 27e and 29 to 34 run without a human and never touch production: everything is proven locally first.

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
- Never change `docs/` except to fix a verified error or to record a "Decision (this document):" that a task explicitly asks for. If a contract changes (API, schema, SSE event, tool, configuration variable, snapshot or image layout, state store operation or Convex function, CLI command), update the owning document in the same commit; if `docs/02-architecture.md` changes or a decision is reversed, add a record in `docs/decisions/` (`D22`, `D23`, …) first, as `AGENTS.md` requires.
- Never widen a task's scope. Extra work discovered on the way becomes a new task file (`NNa-<slug>.md`, inserted after the current task in the table, status `todo`), not part of the current commit.
- If blocked (a failing external dependency, a contradiction with no default in `00-spec-feedback.md`, a secret finding in the owner's content, a missing resource from task 02): write the blocker in "Execution notes", set the status to `blocked` in both places, commit, and stop. Never guess on a contract.
- `working_docs/` is temporary work material (plans, notes, this backlog); `docs/` is the persistent specification. Nothing in `working_docs/` is a contract.
- Never commit secrets or local material: `.env`, `.env.backlog`, `deploy/fly.toml`, `snapshot/` (local target of `askfolio push`), `data/`, `packages/state/.env.local`, `examples/portfolio-demo/assets/`, the owner's workspace (including its `fly.toml`). `git status --porcelain` is checked before every commit.
- Automated tests never call a real LLM provider, the Decisions API, Cloudflare or a real Convex deployment (`AGENTS.md`): they use the mock model, stubbed clients, `MemoryStateStore` and `convex-test`. Live calls happen only in the "Verification" commands that say so, with the resources of task 02; live Convex calls use the development deployment of R8, except the production deployment in task 28.
- Convex deploy keys are never exported by `.env` or `.env.backlog`. A command that needs one sets `CONVEX_DEPLOY_KEY` for that command only: `CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_DEV_DEPLOY_KEY"` for the development deployment (06 onward), `CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY"` for `askfolio push --target fly` in task 28 only. No task deploys Convex functions to production except through `push` in task 28.
- Shell: commands are written for bash and run from the repository root inside the development container (S01, `AGENTS.md` "Development environment", task 02a): `node scripts/container.mjs <command>`, with `-c '<script>'` or a script on stdin for compound commands and Verification blocks. The Convex CLI with the development deploy key (`pnpm --filter @askfolio/state exec convex …`) runs in the container too. Run on the host instead (the container has no docker, no flyctl, no owner credentials and no Windows paths): git; `node working_docs/backlog/readiness/check.mjs` (02, 24); every `docker`, `docker compose` and `fly`/`flyctl` command, including `askfolio push --target fly` (`--dry-run` in 25, the real push in 28); every command that uses `$BACKLOG_OWNER_WORKSPACE` or the owner's git credentials (11, 12, 21, 25, 26, 27, 28); the S02 Windows CLI checks (07, 08, 12, 13, 26, 27). Host-side CLI runs need their own `pnpm install --frozen-lockfile && pnpm build` on the host first (the host has separate `node_modules`). Load configuration with `set -a; . ./.env; . ./.env.backlog; set +a` where the command runs. POSIX-dependent tests use `os.tmpdir()`, never the repository.

## External resources (provided in tasks 02 and 24)

Task 02 provides every resource except the production ones: the R3 production part and R6 depend on the portfolio's domain and are provided in task 24; task 25 uses them only to write the owner workspace's `fly.toml`, and task 28 is the first task that deploys with them. Task 24 also re-checks R4 and R8. The checklist is `readiness/checklist.md` (its "Part 24" for task 24), and `readiness/check.mjs` verifies the resources (default groups for task 02, opt-in group `prod` for task 24).

| Id | Resource | Lives in | Provided in | First used by |
|---|---|---|---|---|
| R1 | LLM key for the OpenAI-compatible endpoint (`ASKFOLIO_LLM_*`) | `.env` | 02 | 11 |
| R2 | OpenAI key for the Decisions API (`ASKFOLIO_JUDGE_API_KEY`) | `.env` | 02 | 19 |
| R3 | Cloudflare Turnstile: documented test keys (local part) | `.env` | 02 | 15 |
| R3 | Cloudflare Turnstile production site key and secret (production part) | `.env.backlog` | 24 | 25 (fly.toml), 28 |
| R4 | Fly.io account, `flyctl` logged in, app created **without volume** (D18) and without machine (task 28's first deploy creates it), primary region `cdg`, region expression `cdg,eu` | flyctl login state, `.env.backlog` | 02 (re-checked in 24) | 12 (dry run), 28 |
| R5 | Owner workspace: `askfolio.yaml`, `profile/PROFILE.md`, 2-3 real repositories of different tiers, sample job offers | outside the repository, path in `.env.backlog` | 02 | 11 |
| R6 | Production allowed origins | `.env.backlog` | 24 | 25 (fly.toml), 28 |
| R7 | Local tools: Node 26, pnpm, git, Docker with compose, ripgrep, flyctl, optional gitleaks and trufflehog | the machine | 01 (checked in 02) | 01 |
| R8 | Convex (D19): Free plan account, project in `aws-eu-west-1`; production deployment with its deploy key and state secret; development deployment with its deploy key and state secret; each secret set in its deployment as `ASKFOLIO_STATE_SECRET` | Convex dashboard, `.env.backlog` (`BACKLOG_CONVEX_*`, `BACKLOG_*_STATE_SECRET`) | 02 (re-checked in 24) | 06 (development), 25 (fly.toml), 28 (production) |

## Sequence

| Id | Title | Depends on | Human required | Size | Status |
|---|---|---|---|---|---|
| 01 | [Monorepo scaffolding](01-monorepo-scaffolding.md) | none | no | M | done |
| 02 | [Readiness and autonomy](02-readiness-and-autonomy.md) | 01 | yes | M | done |
| 02a | [Development container](02a-dev-container.md) | 01 | no | S | done |
| 03 | [Shared contracts and configuration schema](03-shared-contracts-and-config.md) | 02, 02a | no | L | done |
| 04 | [Shared snapshot schemas and validator](04-shared-snapshot-schemas-and-validator.md) | 03 | no | M | done |
| 05 | [State contract and package: `StateStore` interface, memory store, conformance suite](05-state-package-memory-store.md) | 04 | no | L | done |
| 06 | [Convex backend and `ConvexStateStore`](06-convex-backend.md) | 05 | no | L | done |
| 07 | [CLI foundation, init and project commands](07-cli-foundation-and-project-commands.md) | 04 | no | L | done |
| 08 | [CLI files stage: fetch and filter pipeline](08-cli-files-stage.md) | 07 | no | L | done |
| 09 | [CLI secret and personal-data scan](09-cli-secret-scan.md) | 08 | no | M | done |
| 10 | [CLI card generation](10-cli-card-generation.md) | 09 | no | L | done |
| 11 | [CLI build orchestration](11-cli-build-orchestration.md) | 10 | no | M | done |
| 12 | [CLI push: owner image, local target, Convex and Fly deploy](12-cli-push-owner-image.md) | 11, 06 | no | L | done |
| 13 | [CLI log export from the state store](13-cli-log-export.md) | 12 | no | S | done |
| 14 | [Service skeleton: HTTP, CORS, health, snapshot loading](14-service-skeleton.md) | 13 | no | L | done |
| 15 | [Service state wiring: store selection, IP hashing, sessions, Turnstile, budget](15-service-sessions-quotas-budget.md) | 14 | no | L | done |
| 16 | [Degraded mode: store switch, counter cache, degraded budget, recovery](16-degraded-mode.md) | 15 | no | M | done |
| 16a | [Chunked replay of degraded mode](16a-chunked-degraded-replay.md) | 16 | no | S | done |
| 17 | [Agent tools over the scope view](17-agent-tools-scope-view.md) | 14, 16a | no | M | done |
| 18 | [Agent runtime: prompt, LLM client, tool loop](18-agent-runtime-loop.md) | 17 | no | M | done |
| 19 | [Validation layer: pre-check, judge, rewrite loop](19-validation-layer.md) | 18 | no | M | done |
| 20 | [Chat endpoint and SSE protocol](20-chat-endpoint-sse.md) | 16, 19 | no | L | done |
| 21 | [Job-offer analysis and PDF worker](21-job-offer-analysis.md) | 20 | no | L | done |
| 22 | [Widget core: element, session, chat stream](22-widget-core-chat.md) | 20 | no | L | done |
| 23 | [Widget job-offer view, accessibility, demo page](23-widget-job-offer-a11y-demo.md) | 21, 22 | no | M | done |
| 24 | [Production readiness](24-production-readiness.md) | 23 | yes | S | done |
| 25 | [Generic image, compose and local deployment kit](25-deploy-docker-fly.md) | 24 | no | L | done |
| 25a | [Job-offer report reliability](25a-job-offer-report-reliability.md) | 25 | no | S | done |
| 26 | [Eval command and built-in cases](26-eval-command.md) | 25a | no | M | done |
| 26a | [False refusals from cited private file paths](26a-inline-path-false-refusals.md) | 26 | no | S | done |
| 27 | [End-to-end local run and acceptance checklist](27-e2e-acceptance.md) | 26a | no | M | done |
| 27a | [Card evidence paths from collapsed tree entries](27a-card-evidence-collapsed-paths.md) | 27 | no | S | done |
| 27b | [Job-offer report parse failures that end with `stop`](27b-job-offer-report-parse-failures.md) | 27a | no | S | done |
| 27c | [The provider's key-limit refusal is a 403](27c-provider-key-limit-403.md) | 27a | no | S | done |
| 27d | [Widget size: a trigger threshold instead of a fixed cap](27d-widget-size-threshold.md) | 27c | no | S | done |
| 27e | [The owner's profile drafted from their CV](27e-owner-profile-from-cv.md) | 27d | no | S | done |
| 28 | [Production deployment: Convex and Fly](28-production-deployment.md) | 27a, 27b, 27c, 27d, 27e | yes | M | done |
| 28a | [A neutral pronoun for the owner](28a-neutral-owner-pronoun.md) | 28 | no | S | done |
| 28b | [Verify production](28b-verify-production.md) (after 36, 38, 39, 40 and 42) | 28, 36, 38, 39, 40, 42 | yes | S | done |
| 45 | [The widget starts twice when it upgrades](45-widget-starts-twice.md) (closes the widget's scope) | 28b | no | S | done |
| 45a | [A missing `service-url` logs once](45a-missing-service-url-logs-once.md) (left by the reviews of 45 and 44; not urgent) | 45 | no | S | done |
| 28c | [The "hard stream bound" test flake](28c-hard-stream-bound-flake.md) | 28 | no | S | done |
| 28d | [Real-time races in other service tests](28d-real-time-test-races.md) | 28c | no | S | done |
| 28e | [Load timeouts in other service tests](28e-load-timeouts-other-service-tests.md) (deferred until after 29 to 35: stress-only, no production risk) | 28d | no | S | done |
| 29 | [Card writers: decision and specification](29-card-paths-decision.md) | 28, 28a, 28c, 28d | no | M | done |
| 30 | [Card schema, prompts and provenance](30-card-schemas-and-provenance.md) | 29 | no | M | done |
| 31 | [`askfolio card prepare` and `askfolio card check`](31-card-prepare-and-check.md) | 30 | no | L | done |
| 32 | [`askfolio build --cards local`: staleness and provenance](32-build-cards-local.md) | 31 | no | M | done |
| 33 | [API card writer: generous inputs, adaptive tree bound, agentic evaluation](33-api-card-writer-inputs.md) | 30 | no | M | done |
| 34 | [Operator guide, `AGENTS.md` pointer and `askfolio guide`](34-operator-guide.md) | 32, 33 | no | M | done |
| 35 | [Acceptance of the local card path and production push](35-card-writers-acceptance.md) | 34 | yes | M | done |
| 36 | [Robust off-topic detection](36-robust-off-topic-detection.md) | 35 | no | M | done |
| 37 | [Generic image revision check in `push`](37-image-revision-check.md) | 35 | no | S | done |
| 38 | [Launch content](38-launch-content.md) | 36, 37 | yes | M | done |
| 39 | [Integration guide for a portfolio's agent](39-integration-guide.md) | 35, 40 (validation run only) | yes | M | done |
| 40 | [Remove the widget's built-in suggestions](40-remove-widget-suggestions.md) | 35 | no | S | done |
| 41 | [Skip eval case Q1 when the profile states pronouns](41-q1-when-profile-states-pronouns.md) | 28a | no | S | done |
| 42 | [Answers without internal paths](42-answers-without-internal-paths.md) | 41 | yes | M | done |
| 43 | [Limits that let a legitimate question finish](43-limits-for-legitimate-questions.md) (D29, the owner's decisions of 2026-12-01; pushed to production on 2026-12-02 with tasks 57, 59, 60, 61 and 63) | 42 | yes | L | done |
| 44 | [Headless client](44-headless-client.md) (later worksite, after the widget's scope; the owner opens it) | none | yes | L | done |
| 46 | [Headless guide: feedback from the first real integration](46-headless-guide-integration-feedback.md) (the owner's feedback of 2026-11-24) | 44 | yes | M | done |
| 46a | [The widget's texts above the job-offer form](46a-widget-job-offer-form-texts.md) (left by task 46; the owner opens it) | 46 | yes | S | done |
| 47 | [Remove the API card writer](47-remove-api-card-writer.md) (D23, the owner's decision of 2026-11-24) | 35 | no | L | done |
| 48 | [The owner's cards under the single writer, evaluation and production push](48-local-only-cards-acceptance.md) | 47 | yes | S | done |
| 49 | [The owner's context in a card, and limits as guardrails](49-owner-context-in-cards.md) (D24, the owner's decisions of 2026-11-27) | 48 | no | L | done |
| 50 | [The owner's training-project cards with their context, evaluation and production push](50-training-project-cards.md) | 49 | yes | L | done |
| 51 | [The CLI after tasks 47 to 50: the previous card kept by `card prepare`, and messages that name the wrong cause](51-cli-previous-card-and-messages.md) (left by tasks 47, 49 and 50) | 50 | no | M | done |
| 52 | [A removed `scan.allow` entry takes effect at the next build](52-revoked-scan-allowance.md) (left by task 49) | 51 | no | S | done |
| 53 | [Card prompts, version 5: what the owner does not want named, and the date of the last commit](53-card-prompts-v5-owner-limits.md) (left by task 50; D25, approved by the owner on 2026-11-29) | 51 | yes | L | done |
| 54 | [The assistant knows what it is and what it has](54-assistant-knows-what-it-is.md) (D26, the owner's decision of 2026-11-29; done with 53) | 50 | yes | M | done |
| 55 | [The owner's actions outside this repository](55-owner-actions-outside-the-repository.md) (the portfolio's prewritten question and `gitleaks` on 2026-11-29; the production chat turn on the published portfolio, recorded on 2026-12-08) | 50 | yes | S | done |
| 56 | [The built-in evaluation set after its audit](56-eval-set-after-the-audit.md) (the audit the owner asked for on 2026-11-29; the owner decides two changes of the `askfolio eval` contract first) | 54 | yes | M | done |
| 57 | [The private tier protects code that can be copied, not technical words](57-private-tier-protects-copyable-code.md) (D27; measured before and after; its production push is carried by task 43) | 56 | yes | L | done |
| 58 | [A development option that logs the candidates the validation layer rejects](58-debug-log-of-rejected-candidates.md) (the owner's request of 2026-11-30, after task 57; refused in production) | 57 | yes | S | done |
| 59 | [The judge's rubric states the intent; naming the rejected passage, tried and withdrawn](59-rewrite-names-the-rejected-passage.md) (the owner's decisions of 2026-11-30 and 2026-12-01, on the measures made with the option of task 58) | 58 | yes | M | done |
| 60 | [A judge failure ends the turn with an error](60-judge-failure-is-an-error.md) (D28, the owner's decision of 2026-12-01; no paid run) | 59 | yes | S | done |
| 61 | [A tool parameter pattern every provider accepts](61-tool-schema-pattern-every-provider-accepts.md) (found by the owner's model trial of 2026-12-01; one line and its tests) | 60 | no | S | done |
| 62 | [A spend ceiling per visitor, shown as a share used](62-spend-ceiling-per-visitor.md) (the owner's idea of 2026-12-01, D29; decided with the owner on 2026-12-04: 1.00 USD per visitor and 4.00 USD per day by default, a gauge from 50 percent, D31; one `budget` field with three values, 2026-12-05; pushed to production with 0.2.0 on 2026-12-05; the owner's portfolio draws its own gauge later) | 64 | yes | L | done |
| 63 | [A reservation refuses a request, it does not close the day](63-a-reservation-does-not-close-the-day.md) (the owner's decision of 2026-12-01; ships with task 43's production push) | 43 | no | S | done |
| 64 | [Version 0.2.0, and the widget distributed by GitHub release](64-version-0-2-0-and-github-release.md) (the owner's decisions of 2026-12-02: the tag `v0.1.0` on the production commit, no npm package; the first release is made at the next production push) | 63 | no | S | done |
| 65 | [A release is built and published by a workflow when its tag is pushed](65-release-workflow-on-tag.md) (the owner's decision of 2026-12-04: GitHub Actions; D32 amends D30; rehearsed on `main` on 2026-12-05, 52 seconds; the first real release, `v0.2.0`, made by the workflow the same day) | 64 | yes | S | done |
| 66 | [The repository's checks run on every pull request and on every push to `dev` and `main`](66-checks-workflow-on-pull-requests.md) (the owner's decision of 2026-12-04; `askfolio eval` stays out, D8; pull request 1 green on 2026-12-05: checks 5 min 13 s, image 42 s) | 65 | yes | S | done |
| 67 | [What the service said of a day is kept for the day it was said](67-usage-across-utc-midnight.md) (reported by the review of the portfolio's integration on 2026-12-06 and reproduced the same day: a share or a budget received just after 00:00 UTC is kept for the new day, in the headless client and in the widget; low severity; the owner's decision of 2026-12-06: a correction in the clients only, dated at the send of the request, no change of the contract; implemented and reviewed the same day; validated by the owner and merged on 2026-12-07; pushed to production and released as 0.2.1 on 2026-12-08) | 62 | yes | M | done |
| 69 | [The evaluation is graded by a local agent; the API grader stays as the fallback](69-eval-graded-by-a-local-agent.md) (the owner's remark of 2026-12-08: the grader of `askfolio eval` is the last model call of the CLI; before task 68; D33 amends D8 and D23; its decisions 1 to 7 confirmed by the owner on 2026-12-08; implemented, reviewed and compared with the API grader on a paid targeted run the same day; decision 5 amended by the owner afterwards: the agent that starts the grading agent states its model and effort; validated by the owner and merged on 2026-12-08) | 67 | yes | L | done |
| 68 | [A native Anthropic provider, and an ordered failover between two providers](68-anthropic-provider-and-failover.md) (the owner's request of 2026-12-08: the API credits a Claude Max plan includes, Claude Haiku 5.5 first and OpenRouter as the fallback, the order by configuration; after task 69; D34 amends D2; its decisions confirmed by the owner on 2026-12-08) | 69 | yes | L | done |
| 70 | [The long-prompt price of an Anthropic model is configuration](70-anthropic-long-prompt-factor.md) (found by the comparison of models of 2026-12-09: the five-times price above 100 000 prompt tokens is Haiku 5.5's, and the service applies it to every Anthropic model; approved by the owner the same day) | 68 | no | S | done |
| 70a | [The long-prompt factor follows the model: Haiku 5.5's tier is the exception](70a-long-prompt-factor-follows-the-model.md) (the owner's correction of task 70's default, 2026-12-09) | 70 | no | S | in-progress |

Sizes: S fits easily in one session; M is one full session; L is one long session and the task file lists what may be split off as `NNa` if the session runs out.

## Branching convention

- `dev` is the integration branch of the backlog. `main` keeps the reviewed specification and receives `dev` only at review points the human chooses.
- One temporary branch per task, `backlog/NN-<slug>` (for example `backlog/14-service-skeleton`), created from an up-to-date `dev`. All the work of the task is committed there, each commit subject ending with `[task NN]`. The status change in this README and the execution notes are part of the task's last commit.
- A task is merged into `dev` only when it is finished and validated: every "Verification" command and the baseline pass, an independent reviewer (a separate agent that did not write the change) reviewed the diff against the task and its governing documents, and the supervising agent arbitrated the findings: each finding is fixed on the task branch or rejected with a reason in "Execution notes". This double review is sufficient for tasks marked "Human required: no"; for a task marked "Human required: yes", the human also validates. Merge with `git merge --no-ff backlog/NN-<slug>` so that each task stays one revertible unit, then delete the task branch.
- A blocked task stays on its branch, unmerged, until it is unblocked; the next task does not start (tasks are sequential).
- No rebase or force-push on `dev` or `main`. A merged task that must be undone is reverted on `dev` with `git revert -m 1 <merge commit>`, and its status goes back to `todo`.
- The human merges `dev` into `main` after task 28 (the production deployment that follows task 27's local acceptance checklist), or at intermediate review points they choose (natural points: after 12, after 23).

Rationale: `main` keeps the reviewed specification stable while the backlog runs; a branch per task isolates unfinished or unvalidated work from `dev`, and a `--no-ff` merge keeps each validated task one reviewable, revertible unit; the branch history, the per-task verification and the independent review are the review trail (the checks run locally before a commit, and the workflow `checks.yml` runs them again on a clean machine for every push to `dev` and `main` and every pull request; the evaluation is on demand and never part of a pipeline, D8).

Task 01 was committed directly on `dev`; the per-task branches apply from task 02 on.
