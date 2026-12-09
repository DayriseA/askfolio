# 02 — Readiness and autonomy
**Status:** done
**Depends on:** 01
**Human required:** yes. Only the owner can create accounts, keys, the Fly app, the Convex project, and provide personal content; only the owner can answer the blocking questions of `00-spec-feedback.md`. The other tasks that need a human by design are 24 (production resources) and 28 (the owner's go-ahead for the production deployment).
**Size:** M
## Goal
Every external account, key, secret, tool and piece of content that the backlog needs, except the production resources of task 24 (R3 production part, R6), is present, stored in the right place, never committed, and proven to work by a minimal live call. The blocking questions of `00-spec-feedback.md` are answered. After this task, agents run tasks 03 to 23 without a human; task [24](24-production-readiness.md) collects the production resources from the owner before the Fly deployment of task 28.
## Governing documents
- `docs/10-configuration-reference.md` (all variables; §2.7 state store variables; §4 Convex deployment environment and owner-side settings: `CONVEX_DEPLOY_KEY`, region expression; §5 budget notes; §6 examples; §7 validation rules)
- `docs/07-maintainer-cli.md` §1.3 (CLI environment and prerequisites: git ≥ 2.30, gitleaks, trufflehog, flyctl, Docker, `CONVEX_DEPLOY_KEY`), §3.1 (first setup: Convex project in `aws-eu-west-1`, Fly app without volume, machine created by the first deploy), §3.10 (region expression)
- `docs/06-security-and-abuse.md` §4.1 (provider key daily limit, judge key monthly budget), §4.3 (Turnstile and test keys), §7.1 (Convex: secret, deploy key, two-factor authentication), §8 (secrets handling)
- `docs/03-api-contract.md` §4.3 (Turnstile siteverify, test keys, dummy token)
- `docs/05-agent-runtime.md` §2.2 (OpenRouter default provider options), §5.3 (Decisions API request shape), §8.3 (Convex deployment)
- `docs/decisions/D18-fly-io-machines-hosting.md` (one shared-cpu-1x machine, no volume, region expression `cdg,eu`), `D19-convex-state-store.md` (Convex in `aws-eu-west-1`, Free plan, deploy key on the owner's machine), `docs/11-roadmap.md` §1.6 (`fly.toml.example`: one shared-cpu-1x machine, `primary_region = "cdg"`, 512 MB, no volume)
- `docs/decisions/D13-separate-open-source-project.md` (owner content never enters the repository)
- `00-spec-feedback.md` (all items marked "Blocks autonomy: yes")
## Scope
### In
- Read the whole repository (README, AGENTS, docs, decisions, this backlog).
- Write the human checklist and the verification script below.
- Set the task `blocked` with a message to the human; resume when the human has completed the checklist; run the script; mark `done` only when every check of the default run passes.
- R3, local part only: Cloudflare's documented test keys in `.env` and Siteverify with the test secret (needed by local development and `askfolio eval`).
### Out (explicitly deferred to which task)
- Production allowed origins (R6) and the production Turnstile widget and keys (R3 production part): 24. The portfolio's domain is not known yet (owner decision, 2026-10-21); the checklist keeps their content in its "Part 24", and their checks are in the opt-in group `prod` of `check.mjs`.
- Setting Fly secrets, creating the machine and deploying: 28. Generating `ASKFOLIO_SESSION_SECRET` for production: 28.
- Deploying Convex functions: 06 (development deployment), 25 (production). Readiness only creates the deployments and sets their `ASKFOLIO_STATE_SECRET` environment variable.
- Building the owner's snapshot: 11 (smoke), 27 (full).
## Deliverables
- `working_docs/backlog/readiness/checklist.md`: one section per resource R1-R8 (README table), each with: what to obtain, exact steps, where it goes, the variable names, what must never be committed, how it is verified. The R3 production part and R6 sit in a separate final part titled for task 24, marked "not now". Content requirements below.
- `working_docs/backlog/readiness/check.mjs`: Node 26 script, no dependencies, using global `fetch`; reads `.env` and `.env.backlog` itself (simple `KEY=VALUE` parser); prints one `PASS`/`FAIL`/`SKIP` line per check and never prints a secret value (show at most the first 4 characters, then `…`); exits 1 on any `FAIL`. Without arguments it runs the default groups `tools`, `env`, `R1`, `R2`, `R3` (local part), `R4`, `R5`, `R8`, `hygiene`; the opt-in group `prod` (R3 production checks and R6, task 24) runs only when named and prints nothing otherwise.
- Human-owned, never committed: `.env` (repository root), `.env.backlog` (repository root), the owner workspace outside the repository, flyctl login state, the Convex account, project, deployments and their environment variables.
- Answers written by the human under the "Answer" line of each blocking item in `00-spec-feedback.md`.
### Checklist content (minimum)
| Id | Item | Where | Never commit |
|---|---|---|---|
| R1 | Dedicated key for the OpenAI-compatible endpoint (OpenRouter by default) with a **daily** credit limit of about 1.5 × `ASKFOLIO_DAILY_BUDGET_USD`; `ASKFOLIO_LLM_BASE_URL`, `ASKFOLIO_LLM_API_KEY`, `ASKFOLIO_LLM_MODEL`; optional `ASKFOLIO_CARD_MODEL`, `ASKFOLIO_LLM_PROVIDER_OPTIONS` | `.env` | the key |
| R2 | OpenAI project key with a monthly budget, Decisions API access for `ASKFOLIO_JUDGE_MODEL` (`gpt-6-luna`): `ASKFOLIO_JUDGE_API_KEY` | `.env` | the key |
| R3 | Local part (this task): `.env` keeps the documented test keys `1x00000000000000000000AA` / `1x0000000000000000000000000000000AA` (required by `askfolio eval` and local development). Production part (**task 24**, not this task): Turnstile widget in the Cloudflare dashboard with the portfolio hostnames; `BACKLOG_PROD_TURNSTILE_SITE_KEY`, `BACKLOG_PROD_TURNSTILE_SECRET` | `.env` (test keys); `.env.backlog` (production, task 24) | the production secret |
| R4 | Fly.io account; `flyctl` installed and logged in (`fly auth whoami --json`); app created (`fly apps create <app>`) with **no volume** (D18) and no machine (the first deploy of task 28 creates it, `docs/07` §3.1 step 9); `BACKLOG_FLY_APP`, `BACKLOG_FLY_REGION=cdg` (`primary_region`), `BACKLOG_FLY_REGION_EXPRESSION=cdg,eu` (region expression of the runbook, `docs/07` §3.10, `docs/10` §4), `ASKFOLIO_PUBLIC_URL=https://<app>.fly.dev` | flyctl state, `.env.backlog` | Fly tokens |
| R5 | Owner workspace **outside the repository** (`BACKLOG_OWNER_WORKSPACE`): `askfolio.yaml` written from `examples/askfolio.example.yaml` with real `owner`, and 2-3 real projects: at least one `public` and one `private` (required by the eval, `docs/06` §12), ideally one `summary-only`; `profile/PROFILE.md` from the template of `docs/04` §7 (no phone, no postal address, only `owner.emails`); git access to every source with the owner's credential helper or ssh agent from the execution environment; `job-offers/offer.txt` and `job-offers/offer.pdf` (a real, text-layer PDF, ≤ 5 MiB, ≤ 20 pages) | workspace | everything (owner content, D13) |
| R6 | **Task 24**, not this task: production allowed origins (`https` only, exact, comma-separated): `BACKLOG_PROD_ALLOWED_ORIGINS` | `.env.backlog` | n/a |
| R7 | Node 26, pnpm (version of `packageManager`), git ≥ 2.30 (≥ 2.40 recommended, S07), Docker with compose v2, ripgrep (`rg`) on `PATH`, flyctl; optional gitleaks and trufflehog | machine | n/a |
| R8 | Convex account on the Free plan with two-factor authentication; one project in `aws-eu-west-1` (fixed at creation); its production deployment with a production deploy key, and the owner's development deployment with a development deploy key; one state secret (≥ 32 characters) per deployment, set in that deployment as the Convex environment variable `ASKFOLIO_STATE_SECRET`, the two secrets different: `BACKLOG_CONVEX_PROD_URL`, `BACKLOG_CONVEX_PROD_DEPLOY_KEY`, `BACKLOG_PROD_STATE_SECRET`, `BACKLOG_CONVEX_DEV_URL`, `BACKLOG_CONVEX_DEV_DEPLOY_KEY`, `BACKLOG_DEV_STATE_SECRET`; `.env` keeps `ASKFOLIO_STATE_URL` empty (in-memory state for local runs) and never holds `CONVEX_*` | Convex dashboard, `.env.backlog` | deploy keys, state secrets, `packages/state/.env.local` |
| R9 | **Task 68**, optional: an Anthropic Console API key (never a subscription token) of the organisation the owner's plan credits arrive in, auto-reload off, for a deployment that lists `anthropic` in `ASKFOLIO_LLM_PROVIDERS` (D34): `ASKFOLIO_ANTHROPIC_API_KEY`; checked by the opt-in group `R9` of `check.mjs` | `.env` | the key |

Where the R8 values go later: task 06 deploys the functions to the development deployment (`CONVEX_DEPLOY_KEY` set from `BACKLOG_CONVEX_DEV_DEPLOY_KEY` for that one command); tasks 13, 15, 16 and 27 point a local CLI or service at the development deployment explicitly; task 25 puts `BACKLOG_CONVEX_PROD_URL` in the `[env]` of the deployment's `fly.toml` as `ASKFOLIO_STATE_URL`; task 28 puts `BACKLOG_PROD_STATE_SECRET` in `fly secrets` as `ASKFOLIO_STATE_SECRET`, and passes `BACKLOG_CONVEX_PROD_DEPLOY_KEY` as `CONVEX_DEPLOY_KEY` to `askfolio push --target fly` only.

The checklist also states: `.env` and `.env.backlog` are gitignored by the existing `.env` / `.env.*` rules (verify with `git check-ignore`); the local `.env` uses `ASKFOLIO_ENV=development` and `ASKFOLIO_DAILY_BUDGET_USD=2.00` with raised session limits for eval runs (S04); S01 is answered (owner, 2026-10-21: hybrid; agents run on the Windows host and every development command runs in the Linux dev container of `deploy/dev/` through `node scripts/container.mjs`, task 02a; Windows native only for git, this readiness check, docker and fly commands, owner-workspace and owner-git-credential work, and the S02 CLI checks; WSL2 is not used), so the checklist describes native Windows (Git Bash, PowerShell) only; S02 is answered (owner-side commands must work natively on Windows and on Linux/macOS), so the owner content and git credentials must be usable natively on the Windows host.
## Acceptance criteria
1. `checklist.md` covers R1-R8 with the columns above and the never-commit list.
2. `node working_docs/backlog/readiness/check.mjs`, without arguments (the default groups `tools`, `env`, `R1`, `R2`, `R3`, `R4`, `R5`, `R8`, `hygiene`), exits 0 and prints `PASS` for every check below (SKIP allowed only for gitleaks and trufflehog). The R3 production checks and R6 (opt-in group `prod`) are not part of this criterion: task 24 runs them.
   - tools: `node --version` is 26.x (D10); `pnpm --version` equals `packageManager`; `git --version` ≥ 2.30; `docker compose version`; `rg --version`; `fly version`.
   - R1: `POST {ASKFOLIO_LLM_BASE_URL}/chat/completions` with `ASKFOLIO_LLM_MODEL`, `max_tokens: 16`, one trivial tool definition, and the body fields of `ASKFOLIO_LLM_PROVIDER_OPTIONS` (merged for any host, `docs/05` §2.2, `docs/10` §1) or, when unset and the host is `openrouter.ai`, the default `{"provider":{"data_collection":"deny","zdr":true,"require_parameters":true}}` (S37); HTTP 200 with a `choices` array. Repeat with `ASKFOLIO_CARD_MODEL` when set.
   - R2: `POST https://api.openai.com/v1/decisions` (or `ASKFOLIO_JUDGE_BASE_URL`) with the body shape of `docs/05` §5.3 and a one-line rubric; HTTP 200 and `answers[0].type === "predicate"` with a numeric `probability`.
   - R3 (local part): `.env` holds the documented test site key and secret; Siteverify with the test secret and token `XXXX.DUMMY.TOKEN.XXXX` returns `success: true`.
   - R4: `fly auth whoami --json` succeeds; `BACKLOG_FLY_REGION=cdg`; `BACKLOG_FLY_REGION_EXPRESSION` is a comma-separated list of region codes or aliases starting with `cdg` (default `cdg,eu`); `fly status -a $BACKLOG_FLY_APP` succeeds; `fly volumes list -a $BACKLOG_FLY_APP --json` lists **no** live volume (FAIL otherwise: D18 requires none, and a volume would be billed and never mounted); `fly machine list -a $BACKLOG_FLY_APP --json` lists no machine (task 28 creates it).
   - R5: `askfolio.yaml` and `profile/PROFILE.md` exist in `BACKLOG_OWNER_WORKSPACE`, which is outside the repository; for every `source:` line, `git ls-remote <source>` (remote) or `git -C <path> rev-parse HEAD` (local) succeeds; tiers found include `public` and `private`; both job-offer files exist and the PDF starts with `%PDF-`.
   - R8, for the production and the development deployment: the URL is exactly `https://<name>.convex.cloud`; the deploy key is a `prod:` (respectively `dev:`) key for that deployment name; `GET <url>/api/v1/deployment_info` with `Authorization: Convex <key>` answers `200`, `kind: "cloud"` and the matching `deploymentType` (URL answers, key valid); `GET <url>/api/v1/list_environment_variables` shows `ASKFOLIO_STATE_SECRET` equal to the local secret of at least 32 characters (never printed); the two deployments and secrets differ; `.env` leaves `ASKFOLIO_STATE_URL` empty or names the development deployment, never production. Read-only calls only: nothing is deployed.
   - env: in addition, neither file defines a `CONVEX_*` variable, and every `ASKFOLIO_*` name of either file is documented in `docs/10-configuration-reference.md` (the service only warns on an unknown name, so a misspelled variable would silently keep its default).
   - hygiene: `git check-ignore -q` succeeds for `.env`, `.env.backlog`, `snapshot/manifest.json` and `packages/state/.env.local`; `git status --porcelain` lists neither env file; none of them, `snapshot` nor `deploy/fly.toml` is tracked.
3. Every item of `00-spec-feedback.md` marked "Blocks autonomy: yes" has a non-empty "Answer".
4. The script output (with secrets masked) is pasted in "Execution notes".
5. The owner's confirmation that both Convex deployments are in region EU West (Ireland, `aws-eu-west-1`) and that the team is on the Free plan is recorded in "Execution notes" (no read-only API reachable with a deploy key reports them).
## Verification
```bash
node working_docs/backlog/readiness/check.mjs; echo "exit=$?"     # default groups; exit=0
git check-ignore .env .env.backlog                               # both printed
git status --porcelain | grep -E '\.env|fly\.toml' && echo LEAK || echo clean
grep -n "Blocks autonomy: yes" -A6 working_docs/backlog/00-spec-feedback.md | grep -c "Answer: ."
```
## Notes for the implementer
- Workflow: write the two deliverables, commit them, set status `blocked` with the note "Waiting for the human to complete readiness/checklist.md and answer blocking items", stop. The next session resumes: run the script, fix the script if it is wrong (never weaken a check), mark `done`.
- Live calls in the script cost fractions of a cent; keep `max_tokens` tiny. R4 and R8 calls are free and read-only.
- R8 uses the Convex deployment API (Beta, https://docs.convex.dev/deployment-platform-api, checked 2026-10-21). If its response shape changes, fix `check.mjs`; never replace a failing comparison by a weaker one.
- To verify at the first run with real R8 values (task 02 resume): (1) the deployment API is Beta: if `deployment_info` or `list_environment_variables` answers differently or not at all, fall back to the Convex CLI on the host for that run (`CONVEX_DEPLOY_KEY=<key> npx convex env get ASKFOLIO_STATE_SECRET` compared in the shell with the local secret, never printed), record it, and fix `check.mjs` to the actual API; (2) the Deployment URL format of EU deployments is assumed to be `https://<name>.convex.cloud` (the check also accepts extra labels before `.convex.cloud`): if the dashboard shows another host, widen `convexUrl` in `check.mjs` to that documented form, keeping the URL/key name match, and record it.
- Never print or log `.env` values; never write them into the task file.
- If R1 fails with "no endpoints found" on OpenRouter, the default privacy routing excludes every host for the model. S37 answer, in this order: (1) set `ASKFOLIO_LLM_PROVIDER_OPTIONS={"provider":{"data_collection":"deny","require_parameters":true}}` in `.env` (drop `zdr`, keep `data_collection: deny`) and rerun the check; (2) only if it still fails, the human changes `ASKFOLIO_LLM_MODEL`. Never drop `data_collection: deny`. Record which step was needed.
- Variables prefixed `BACKLOG_` are backlog tooling only, not product configuration; they must never be read by product code.
- Production resources are not asked for here: R3 production part and R6 are provided in task 24 ([`24-production-readiness.md`](24-production-readiness.md)), a human gate ahead of the production deployment of task 28 (owner decision, 2026-10-21: the portfolio website and its domain do not exist yet). Never run the `prod` group to decide this task.
## Execution notes
Branch `backlog/02-readiness-and-autonomy`, 2026-10-20 and 2026-10-21.

### What exists
- `readiness/checklist.md`: S01 first, then R1-R8 with native Windows steps (Git Bash, PowerShell), the `.env` and `.env.backlog` templates, troubleshooting, and "Part 24" for task 24.
- `readiness/check.mjs`: Node 26, zero dependencies, masked output; default groups `tools`, `env`, `R1`, `R2`, `R3` (local part), `R4`, `R5`, `R8`, `hygiene`, and the opt-in group `prod` (R3 production part and R6, task 24).
- Checks beyond the minimum, all stricter: S04 values and LF/no-BOM in `.env`; `data_collection: deny` kept on OpenRouter (S37); production Turnstile keys must not be test keys; job-offer size limits; R5 sources must be https, ssh or local git work trees (`rev-parse --show-toplevel`); none of `.env`, `.env.backlog`, `deploy/fly.toml` tracked; `R4/no-volume` (a volume is billed and never mounted) and `R4/machines` (no machine before task 28); `R8` read-only through the Convex deployment API; `env` refuses `CONVEX_*` variables and `ASKFOLIO_*` names not documented in `docs/10` in both files; `hygiene` also covers `snapshot/` and `packages/state/.env.local`.
- Task file fix, docs win: `ASKFOLIO_LLM_PROVIDER_OPTIONS` is merged for any host and only its default depends on `openrouter.ai` (`docs/05` §2.2, `docs/10` §1).
- Validation rule recorded in the README: independent review plus supervisor arbitration. Task 01 was committed on `dev`; the per-task branches apply from this task on (README).

### Owner decisions and answers
- S01 answered by the owner: hybrid model, development commands in the Linux dev container of task 02a (`node scripts/container.mjs`), host only for git, the readiness script, docker and fly, owner-workspace work and the S02 checks. WSL2 is not used.
- The portfolio domain does not exist yet: R3 production and R6 are provided in the human gate task 24, ahead of task 28, and checked by the opt-in group `prod`.
- OpenRouter: one dedicated key with a daily limit in the default workspace; a separate workspace was considered and rejected (budgets per workspace are Enterprise-only, privacy settings are account-wide).
- Fly research: `fly machine create` and `fly machine clone` accept region lists such as `cdg,eu` (docs, modified 2026-10-19).

### Reviews and verification
- Independent reviews: 7 defects in the script and checklist (redaction after truncation, local source inside a parent repository, `..owner` path test, R1 error replies accepted, `git://` sources, clone order, Git Bash ssh agent), all fixed and covered by fake-root tests; then no security defect and 5 findings (incomplete host-only list, `ASKFOLIO_` prefix used by the dev container, stale S01 text in the checklist, a task 25 note contradicting "no additional machines", per-package volume guard and per-clone compose project), all fixed.
- R1 and R2 provided by the owner: `check.mjs R1` and `check.mjs R2` PASS (R1 with the default S37 privacy routing, no relaxation needed). R7 complete (ripgrep 15.2.0 installed).
- Host `pnpm lint` passes; container baseline (lint, typecheck, test, build) exits 0; `check.mjs tools env R3 hygiene`: 17 PASS, 0 FAIL, 2 SKIP.

### Follow-ups and status
- R4: app `redacted-fly-app` created by the supervisor at the owner's request (`fly apps create --org personal`), no volume, no machine.
- R5: owner workspace `C:/Users/dayri/Repos/askfolio-owner` (sibling of the repository). Three owner repositories over https (public, private, summary-only), reachable with `git ls-remote` without prompt. Profile and job offers are synthetic test content for V1 development, agreed with the owner; the owner writes the real profile before production (task 24).
- R8: Convex Free plan, project `askfolio` created in EU West (owner confirmation; both deployment URLs are `*.eu-west-1.convex.cloud`). Production deploy key least-privilege (`deployment:deploy`, `deployment:env:view`, `deployment:env:write`), development key with all permissions. State secrets generated by the supervisor and set in each deployment through the deployment API (`update_environment_variables`); never printed. Script fix: the least-privilege production key gets `403` from `deployment_info`, so `R8/prod-deployment` proves the URL and key through `list_environment_variables` and the deployment through the `prod:` key prefix (no check weakened); the regional URL form `https://<name>.<region>.convex.cloud` is documented in the checklist.
- S37: no relaxation needed (default privacy routing).
- Task 12: `.env.backlog` holds `ASKFOLIO_PUBLIC_URL`; check that `push --target local:` does not fail when the Fly app is not deployed yet.

### Final run (2026-10-21, secrets masked)
```
Askfolio readiness check (tasks 02 and 24), repository C:\Users\dayri\Repos\askfolio, Node v26.8.1, win32
Groups: tools, env, R1, R2, R3, R4, R5, R8, hygiene (production group prod not selected: task 24)
PASS  tools/node                   node --version is v26.8.1
PASS  tools/pnpm                   pnpm --version is 12.11.2 (packageManager)
PASS  tools/git                    git version 2.53.0.windows.1
PASS  tools/docker-compose         Docker Compose version v5.6.0
PASS  tools/ripgrep                ripgrep 15.2.0 (rev e89fff89ac)
PASS  tools/flyctl                 fly.EXE v0.4.111 windows/amd64 Commit: 95b7f3e777a4c685599b6b75cfcfc0d8cbbd9fd9 BuildDate: 2026-09-30T17:26:04Z
SKIP  tools/gitleaks               optional, not on PATH
SKIP  tools/trufflehog             optional, not on PATH
PASS  env/.env                     13 variables, parses cleanly (LF, bash-safe)
PASS  env/.env.backlog             11 variables, parses cleanly (LF, bash-safe)
PASS  env/ASKFOLIO_ENV             development (S04)
PASS  env/daily-budget             ASKFOLIO_DAILY_BUDGET_USD=2.00 (S04)
PASS  env/session-rate             ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR=200 (S04, eval)
PASS  R1/llm-model                 deepseek/deepseek-v4.1-flash-1017: HTTP 200, 1 choice(s), served by BaseTen, cost 0.00009 USD; provider options: OpenRouter default; ASKFOLIO_CARD_MODEL unset, cards use this model
PASS  R2/decisions-api             gpt-6-luna: HTTP 200, answers[0] predicate "discloses_code", probability 0
PASS  R3/local-test-keys           .env uses the documented always-pass test site key and secret
PASS  R3/siteverify-test           test secret + dummy token: success true
PASS  R4/region                    BACKLOG_FLY_REGION=cdg (primary_region)
PASS  R4/region-expression         BACKLOG_FLY_REGION_EXPRESSION=cdg,eu (default, D18)
PASS  R4/public-url                ASKFOLIO_PUBLIC_URL=https://redacted-fly-app.fly.dev
PASS  R4/whoami                    logged in as adri…
PASS  R4/app-status                fly status -a redacted-fly-app succeeded
PASS  R4/no-volume                 the app has no volume (D18: stateless machine)
PASS  R4/machines                  no machine yet (task 25 creates it with the first deploy)
PASS  R5/workspace                 exists, outside the repository
PASS  R5/askfolio.yaml             present
PASS  R5/PROFILE.md                profile/PROFILE.md present
PASS  R5/tiers                     3 project(s): public, private, summary-only
PASS  R5/source-1                  remote, git ls-remote succeeded
PASS  R5/source-2                  remote, git ls-remote succeeded
PASS  R5/source-3                  remote, git ls-remote succeeded
PASS  R5/offer.txt                 2995 characters
PASS  R5/offer.pdf                 starts with %PDF-, 5 KiB, 2 page(s) detected
PASS  R8/prod-url                  BACKLOG_CONVEX_PROD_URL=https://redacted-convex-prod.eu-west-1.convex.cloud
PASS  R8/prod-deploy-key           prod deploy key for redacted-convex-prod (prod…)
PASS  R8/prod-deployment           answers, least-privilege prod key accepted (deployment_info needs a permission this key lacks; checked through list_environment_variables), deployment named by the prod: key (region: confirm in the dashboard)
PASS  R8/prod-state-secret         Convex ASKFOLIO_STATE_SECRET equals BACKLOG_PROD_STATE_SECRET (64 characters)
PASS  R8/dev-url                   BACKLOG_CONVEX_DEV_URL=https://redacted-convex-dev.eu-west-1.convex.cloud
PASS  R8/dev-deploy-key            dev deploy key for redacted-convex-dev (dev:…)
PASS  R8/dev-deployment            answers, key accepted, cloud dev deployment of project askfolio (region: confirm in the dashboard)
PASS  R8/dev-state-secret          Convex ASKFOLIO_STATE_SECRET equals BACKLOG_DEV_STATE_SECRET (64 characters)
PASS  R8/separation                production and development deployments and secrets are distinct
PASS  R8/local-env                 .env leaves ASKFOLIO_STATE_URL empty: local services keep state in memory
PASS  hygiene/ignored .env         git check-ignore: ignored
PASS  hygiene/ignored .env.backlog git check-ignore: ignored
PASS  hygiene/ignored snapshot/manifest.json git check-ignore: ignored
PASS  hygiene/ignored packages/state/.env.local git check-ignore: ignored
PASS  hygiene/git-status           git status --porcelain lists neither .env nor .env.backlog
PASS  hygiene/not-tracked          .env, .env.backlog, deploy/fly.toml, snapshot, packages/state/.env.local are not tracked

47 PASS, 0 FAIL, 2 SKIP
```
`git check-ignore .env .env.backlog` prints both; no `.env` or `fly.toml` in `git status`; blocking items answered: 1 (S01).
