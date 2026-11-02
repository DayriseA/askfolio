# 24 — Production readiness
**Status:** done
**Depends on:** 23
**Human required:** yes. Only the owner knows the portfolio's production domain and can create the Turnstile widget in their Cloudflare account. Owner decision of 2026-10-21: the production resources depend on the portfolio's domain, so they are collected in this human gate ahead of the production deployment (task 28) rather than in task 02.
**Size:** S
## Goal
The production resources that task 28 needs and task 02 did not collect are present, stored in `.env.backlog`, never committed, and proven to work: the production allowed origins (R6), the production Turnstile widget with its site key and secret (R3, production part), a re-check that the Fly app of task 02 (R4) is still present, still without volume and without machine, and a re-check that the Convex deployments, deploy keys and state secrets of task 02 (R8) still work. After this task, agents run tasks 25 to 27 locally without a human; task 28 needs only the owner's go-ahead.
## Governing documents
- `docs/10-configuration-reference.md` §2.1 (`ASKFOLIO_ALLOWED_ORIGINS`, Turnstile variables), §2.7 (state store variables), §4 (Convex environment, region expression), §6 (Fly `[env]` example), §7 (production rules: `https` origins normalised to `scheme://host[:port]`, real Turnstile keys required, test keys rejected, `ASKFOLIO_STATE_URL` required)
- `docs/03-api-contract.md` §3 (CORS and origin allowlist), §4.3 (Turnstile siteverify, test keys, dummy token)
- `docs/06-security-and-abuse.md` §4.3 (Turnstile: hostname must match an allowed origin), §8 (secrets handling)
- `docs/decisions/D18-fly-io-machines-hosting.md` (one app, one stateless machine, no volume), `D19-convex-state-store.md` (Convex in `aws-eu-west-1`)
- `00-spec-feedback.md` S10 (production requires real Turnstile keys), S11 (hostname check), S38 (testing production before the portfolio integrates the widget)
- `02-readiness-and-autonomy.md` (workflow, R4 and R8 definitions), `readiness/checklist.md` "Part 24", `readiness/check.mjs` (groups `prod`, `R4`, `R8`)
## Scope
### In
- Read `AGENTS.md`, this task, the governing documents and "Part 24" of `readiness/checklist.md`.
- Refresh "Part 24" of the checklist if tasks 03 to 23 changed anything it relies on (variable names, origin rules, Turnstile hostname rule); keep the `.env.backlog` lines of the checklist in line with it. Fix `check.mjs` only if it disagrees with the documents, never weakening a check.
- Set the task `blocked` with a message to the human; resume when the human has completed "Part 24"; run the checks; mark `done` only when every check below passes.
### Out (explicitly deferred to which task)
- Writing the `fly.toml` of the owner workspace: 25. Setting Fly secrets, generating `ASKFOLIO_SESSION_SECRET` for production, deploying: 28.
- Browser checks of the widget with the real Turnstile keys on the portfolio origin: 28 (S38).
- Building the portfolio site or making its domain serve anything: never part of the backlog. The domain does not need to serve a site yet.
- Any R1, R2 or R5 check: done in task 02, not repeated (paid calls for R1 and R2).
- Deploying Convex functions to production, creating the Fly machine: 28.
## Deliverables
- Human-owned, never committed: in `.env.backlog`, `BACKLOG_PROD_ALLOWED_ORIGINS`, `BACKLOG_PROD_TURNSTILE_SITE_KEY`, `BACKLOG_PROD_TURNSTILE_SECRET` (uncommented and filled); the Turnstile widget in the owner's Cloudflare account; the Fly app of task 02, still present and still without volume or machine; the Convex deployments and keys of task 02 (R8), still valid.
- Committed: "Part 24" of `readiness/checklist.md` and `readiness/check.mjs`, only if they needed a refresh; this task file with its execution notes; the README status.
### Checklist content (minimum)
| Id | Item | Where | Never commit |
|---|---|---|---|
| R6 | Production allowed origins: `https` only, exact `https://host[:port]`, comma-separated, no spaces; the domain the portfolio will use, which may not serve a site yet: `BACKLOG_PROD_ALLOWED_ORIGINS` | `.env.backlog` | n/a |
| R3 (production) | Turnstile widget in the Cloudflare dashboard, mode Managed, with exactly the hosts of R6 as hostnames (Cloudflare accepts hostnames that are not live yet), no `localhost`: `BACKLOG_PROD_TURNSTILE_SITE_KEY`, `BACKLOG_PROD_TURNSTILE_SECRET`. `.env` keeps the documented test keys | `.env.backlog` | the secret |
| R4 (re-check) | `fly auth whoami` still logged in; app `BACKLOG_FLY_APP` still present, with no volume and no machine; `BACKLOG_FLY_REGION=cdg`, `BACKLOG_FLY_REGION_EXPRESSION` valid; fix through the R4 section of the checklist if not | flyctl state, `.env.backlog` | Fly tokens |
| R8 (re-check) | Production and development Convex deployments answer, their deploy keys are accepted, `ASKFOLIO_STATE_SECRET` in each deployment equals the local secret; fix through the R8 section of the checklist if not | Convex dashboard, `.env.backlog` | deploy keys, state secrets |
## Acceptance criteria
1. "Part 24" of `readiness/checklist.md` covers R6, R3 (production) and the R4 and R8 re-checks with the columns above, and agrees with the governing documents as they stand after task 23.
2. `node working_docs/backlog/readiness/check.mjs tools env R3 R4 R8 prod hygiene` exits 0 and prints `PASS` for every check (SKIP allowed only for gitleaks and trufflehog), in particular:
   - R6: `R6/allowed-origins`, every origin in `BACKLOG_PROD_ALLOWED_ORIGINS` is exactly `https://host[:port]` with no path, wildcard or trailing slash.
   - R3 (production): `R3/prod-site-key`, the site key is set and is not a Cloudflare test key; `R3/siteverify-prod`, Siteverify with `BACKLOG_PROD_TURNSTILE_SECRET` and the dummy token returns `success: false` **without** `invalid-input-secret` in `error-codes` (proves the secret is valid).
   - R3 (local): `R3/local-test-keys` and `R3/siteverify-test` still pass (`.env` was not switched to production keys).
   - R4: `R4/whoami`, `R4/region`, `R4/region-expression`, `R4/public-url`, `R4/app-status`, `R4/no-volume` (no live volume, D18), `R4/machines` (no machine before task 28).
   - R8: `R8/prod-url`, `R8/prod-deploy-key`, `R8/prod-deployment`, `R8/prod-state-secret`, the same four for `dev`, `R8/separation`, `R8/local-env`.
   - hygiene: `.env` and `.env.backlog` ignored, untracked, absent from `git status --porcelain`.
3. The owner confirms that the hostnames of the Turnstile widget equal the hosts of `BACKLOG_PROD_ALLOWED_ORIGINS` (the script cannot check it); the confirmation is recorded in "Execution notes".
4. The script output (with secrets masked) is pasted in "Execution notes"; no secret value appears in the repository.
## Verification
```bash
node working_docs/backlog/readiness/check.mjs tools env R3 R4 R8 prod hygiene; echo "exit=$?"   # exit=0
node working_docs/backlog/readiness/check.mjs prod | grep -c '^PASS'                          # 3
git check-ignore .env .env.backlog                                                            # both printed
git status --porcelain | grep -E '\.env|fly\.toml' && echo LEAK || echo clean                 # clean
```
## Notes for the implementer
- Workflow, as in task 02: refresh "Part 24" if needed, commit, set status `blocked` with the note "Waiting for the human to complete Part 24 of readiness/checklist.md", stop. The next session resumes: run the checks, fix the script if it is wrong (never weaken a check), mark `done`.
- The group `prod` is opt-in: `check.mjs` without arguments never runs it. Name it explicitly, as in "Verification". None of the groups above makes a paid call; do not run `R1` or `R2` here.
- Do not try to reach the portfolio origins (no `curl` to them): the domain may not serve a site yet, and nothing in this task needs it to.
- If an R4 check fails (expired login, deleted app, a volume or machine that appeared), the human fixes it through the R4 section of the checklist; the agent does not create or destroy Fly resources and does not deploy.
- If an R8 check fails (revoked deploy key, changed secret), the human fixes it through the R8 section of the checklist; the agent deploys nothing to Convex here.
- Never print or log `.env.backlog` values; never write them into the task file. The site key is public, but the secret is not.
- Variables prefixed `BACKLOG_` are backlog tooling only; product code never reads them. Task 25 copies them into the `fly.toml` of the owner workspace, Fly secrets and the one `CONVEX_DEPLOY_KEY` of its `push` command.
## Execution notes
- The owner completed Part 24 (2026-10-27).
- Part 24 refreshed after tasks 03 to 23: one owner decision added, the profile shipped by the first production deployment (synthetic or real); the decision on the address found by the task 11 scan was already there. The R6, R3 production, R4 and R8 steps and `check.mjs` needed no change.
- Pre-check before handing over: `node working_docs/backlog/readiness/check.mjs R4 R8 hygiene` gives 23 PASS, 0 FAIL, 0 SKIP (Fly app present, no volume, no machine; both Convex deployments, keys and state secrets valid).
- First full run: one FAIL, `R6/allowed-origins`, because the origin was written with a trailing slash. The trailing slash was removed in `.env.backlog` (one origin, the portfolio's GitHub Pages host); the next run passed. `check.mjs` was not changed.
- Acceptance criterion 3: the hostnames of the production Turnstile widget were read in the Cloudflare dashboard (widget `askfolio`, mode Managed, no pre-clearance, read only, nothing edited): exactly one hostname, equal to the host of `BACKLOG_PROD_ALLOWED_ORIGINS`, no `localhost`. The owner confirmed the widget is theirs and asked for this check.
- Owner decisions (2026-10-27): the address found by the task 11 scan stays excluded (the two `pyproject.toml` exclusions in the owner workspace stay); the first production deployment (task 28) ships the synthetic profile of task 02, the real profile comes later through `askfolio build` and `askfolio push`. Superseded by task 27e: the owner reversed the profile decision; the profile is drafted from the owner's CV before task 28.
- Verification:
  - `check.mjs tools env R3 R4 R8 prod hygiene`: exit 0, 39 PASS, 0 FAIL, 2 SKIP (`tools/gitleaks`, `tools/trufflehog`, optional, not installed).
  - `check.mjs prod | grep -c '^PASS'`: 3.
  - `git check-ignore .env .env.backlog`: both printed. `git status --porcelain | grep -E '\.env|fly\.toml'`: clean.
- Script output, masked by the script itself:

```text
Askfolio readiness check (tasks 02 and 24), repository C:\Users\dayri\Repos\askfolio, Node v26.12.1, win32
Groups: tools, env, R3, R4, R8, hygiene, prod
PASS  tools/node                   node --version is v26.12.1
PASS  tools/pnpm                   pnpm --version is 12.11.2 (packageManager)
PASS  tools/git                    git version 2.53.0.windows.1
PASS  tools/docker-compose         Docker Compose version v5.6.1
PASS  tools/ripgrep                ripgrep 15.2.0 (rev e89fff89ac)
PASS  tools/flyctl                 fly.EXE v0.4.111 windows/amd64 Commit: 95b7f3e777a4c685599b6b75cfcfc0d8cbbd9fd9 BuildDate: 2026-09-30T17:26:04Z
SKIP  tools/gitleaks               optional, not on PATH
SKIP  tools/trufflehog             optional, not on PATH
PASS  env/.env                     13 variables, parses cleanly (LF, bash-safe)
PASS  env/.env.backlog             14 variables, parses cleanly (LF, bash-safe)
PASS  env/ASKFOLIO_ENV             development (S04)
PASS  env/daily-budget             ASKFOLIO_DAILY_BUDGET_USD=2.00 (S04)
PASS  env/session-rate             ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR=200 (S04, eval)
PASS  R3/local-test-keys           .env uses the documented always-pass test site key and secret
PASS  R3/siteverify-test           test secret + dummy token: success true
PASS  R4/region                    BACKLOG_FLY_REGION=cdg (primary_region)
PASS  R4/region-expression         BACKLOG_FLY_REGION_EXPRESSION=cdg,eu (default, D18)
PASS  R4/public-url                ASKFOLIO_PUBLIC_URL=https://redacted-fly-app.fly.dev
PASS  R4/whoami                    logged in as adri…
PASS  R4/app-status                fly status -a redacted-fly-app succeeded
PASS  R4/no-volume                 the app has no volume (D18: stateless machine)
PASS  R4/machines                  no machine yet (task 25 creates it with the first deploy)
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
PASS  R3/prod-site-key             set (0x4A…), not a test key
PASS  R3/siteverify-prod           prod secret + dummy token: success false, error-codes [invalid-input-response] (secret is valid)
PASS  R6/allowed-origins           1 origin(s): https://dayrisea.github.io
PASS  hygiene/ignored .env         git check-ignore: ignored
PASS  hygiene/ignored .env.backlog git check-ignore: ignored
PASS  hygiene/ignored snapshot/manifest.json git check-ignore: ignored
PASS  hygiene/ignored packages/state/.env.local git check-ignore: ignored
PASS  hygiene/git-status           git status --porcelain lists neither .env nor .env.backlog
PASS  hygiene/not-tracked          .env, .env.backlog, deploy/fly.toml, snapshot, packages/state/.env.local are not tracked

39 PASS, 0 FAIL, 2 SKIP
```
- Review: independent reviewer approved (no blocker or major). Its three NITs are applied: the note above says only the profile decision was added on this branch; Part 24 of the checklist no longer says "not now" (heading anchor and every link updated) and its contents entry lists the owner decisions; task 25's header points to the two owner decisions.
