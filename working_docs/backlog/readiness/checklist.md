# Readiness checklist (backlog tasks 02 and 24)

This is the checklist the owner completes so that AI agents can run the V1 backlog without a human. It gathers every account, key, tool and piece of personal content the backlog needs, says exactly where each one goes, and proves everything works with one command: `node working_docs/backlog/readiness/check.mjs`.

It is completed in two sittings:

- **Now, in task 02:** Part 0 to [Final run and hand-back](#final-run-and-hand-back). After it, agents run tasks 03 to 23 without a human. The command without arguments runs the default groups; it does not check anything of the second sitting.
- **Later, in task 24** (ahead of the production deployment of task 28): [Part 24. Production readiness](#part-24-production-readiness-task-24), the production allowed origins (R6) and the production Turnstile widget (R3, production part), which need the portfolio's domain, plus a re-check of the Fly app (R4) and of the Convex deployments (R8). The agent of task 24 stops and hands you that part; skip it now. It is checked by the opt-in group `prod`.

It assumes you have never used OpenRouter, the OpenAI Decisions API, Cloudflare Turnstile, Fly.io or Convex. Follow the parts in order. Budget about two and a half hours now (and about 15 minutes for Part 24 later), and about 20 USD of prepaid credit (10 USD OpenRouter, 5 USD OpenAI, a card on file at Fly.io; Convex stays on its Free plan, no card; actual spend during the backlog is a few dollars).

The snapshot ships inside an image, the Fly machine has **no volume**, and the service keeps its state in **Convex** (EU).

## Contents

- [Part 0. Ground rules](#part-0-ground-rules)
- [Part 1. S01 is answered: where agents run](#part-1-s01-is-answered-where-agents-run)
- [Summary table R1-R8](#summary-table-r1-r8)
- [R7. Local tools](#r7-local-tools)
- [Create `.env` and `.env.backlog`](#create-env-and-envbacklog)
- [R1. LLM key (OpenRouter)](#r1-llm-key-openrouter)
- [R2. Judge key (OpenAI Decisions API)](#r2-judge-key-openai-decisions-api)
- [R3. Cloudflare Turnstile, local test keys](#r3-cloudflare-turnstile-local-test-keys)
- [R4. Fly.io account and app, no volume](#r4-flyio-account-and-app-no-volume)
- [R5. Owner workspace](#r5-owner-workspace)
- [R8. Convex state store](#r8-convex-state-store)
- [R9. Anthropic Console API key (task 68, optional)](#r9-anthropic-console-api-key-task-68-optional)
- [Templates](#templates)
- [Final run and hand-back](#final-run-and-hand-back)
- [Troubleshooting](#troubleshooting)
- [Part 24. Production readiness (task 24)](#part-24-production-readiness-task-24): R6, R3 production, R4 and R8 re-checks, owner decisions

## Part 0. Ground rules

1. **Never commit a secret or personal content.** The following must never be committed, pasted into a task file, into `00-spec-feedback.md`, into a commit message, or into a chat with an AI agent:
   - `.env` and `.env.backlog` (repository root);
   - `deploy/fly.toml` and the `fly.toml` of the owner workspace (written by task 25);
   - the `snapshot/` directory at the repository root (local target of `askfolio push`), `data/` and `.askfolio/` directories;
   - `packages/state/.env.local` (the Convex CLI may write it);
   - the owner workspace (it lives **outside** the repository, decision D13);
   - flyctl login state (`~/.fly/config.yml`) and any Fly token;
   - Convex deploy keys, the state secrets (`BACKLOG_PROD_STATE_SECRET`, `BACKLOG_DEV_STATE_SECRET`) and any `npx convex export` archive;
   - any API key, secret key or screenshot showing one.
2. **`.env` and `.env.backlog` are already gitignored** by the existing rules of `.gitignore` (`.env`, `.env.*` with the exception `!.env.example`, and an explicit `.env.backlog` line). Verify it yourself from the repository root, after creating the files:

   ```bash
   git check-ignore -v .env .env.backlog
   # expected: two lines, for example
   # .gitignore:5:.env	.env
   # .gitignore:15:.env.backlog	.env.backlog
   git status --porcelain | grep -E '\.env|fly\.toml' && echo LEAK || echo clean
   # expected: clean
   ```

   The script checks the same thing (checks `hygiene/*`).
3. **Both files are sourced by bash** (`set -a; . ./.env; . ./.env.backlog; set +a`) and `.env` is also read by docker compose. Therefore: one `KEY=VALUE` per line, no spaces around `=`, LF line endings, UTF-8 without BOM, and any value containing spaces, quotes, braces or `$` (for example JSON) wrapped in **single quotes**. Windows paths are written with forward slashes (`C:/Users/you/askfolio-owner`), never backslashes. The script rejects lines that bash would silently alter (check `env/.env`, `env/.env.backlog`).
4. **Variables prefixed `BACKLOG_`** are backlog tooling only, not product configuration. They go in `.env.backlog`, never in `.env`, and product code never reads them.
5. **Commands** in this file are for Git Bash on the Windows host, unless marked PowerShell. Run them from the repository root unless stated otherwise (S01, Part 1).
6. You can re-run the check at any time, and limit it to some groups to avoid paid calls while you work: `node working_docs/backlog/readiness/check.mjs tools env R3 R4 R5 R8 hygiene`. Default groups (run when no group is named, task 02): `tools`, `env`, `R1`, `R2`, `R3` (local test keys only), `R4`, `R5`, `R8`, `hygiene`. Opt-in groups (run only when named): `prod` (task 24), which holds the production checks `R3/prod-site-key`, `R3/siteverify-prod` and `R6/allowed-origins`, and `R9` (task 68), the Anthropic key. Only `R1`, `R2` and `R9` cost money (fractions of a cent); `R4` runs read-only `fly` commands and `R8` read-only calls to your Convex deployments (free, nothing is deployed).

## Part 1. S01 is answered: where agents run

S01 (`working_docs/backlog/00-spec-feedback.md`, section "Execution environment and platform") is answered by the owner (2026-10-21): a **hybrid** model on this Windows machine. Nothing to answer here; read it so you know where each thing below must exist.

| | Windows host, native (Git Bash, PowerShell) | Linux dev container (`deploy/dev/`, task 02a) |
|---|---|---|
| What runs there | Agents themselves; git; this readiness check (`check.mjs`); `docker` and `fly` commands; work that needs the owner workspace or the owner's git credentials (tasks 11, 12, 21, 25, 26, 27, 28); the S02 owner-side CLI checks | Every development command: install, lint, typecheck, test, build, task verification, through `node scripts/container.mjs` (`node:26-bookworm-slim`, pnpm of `packageManager`, git, ripgrep, user `node`) |
| Where the repository lives | Where it is now (`C:\Users\<you>\Repos\askfolio`) | The same clone, mounted into the container |
| POSIX-only tests (directory `fsync`, `0444`/`0555` modes, `O_NOFOLLOW`, symlink fixtures, `SIGTERM`) | Not run here | Run for real (Linux) |
| Tools to install (R7) | Windows versions, "Git Bash" commands below | Nothing: the container image provides them; it needs Docker Desktop running on the host |
| Git credentials for the owner's repositories | Git Credential Manager (bundled with Git for Windows) for https; for ssh, the Windows OpenSSH agent with `core.sshCommand` pointing git at Windows OpenSSH (R5 step 4) | Not needed |
| flyctl login | `fly auth login` in Git Bash | Not needed |
| Convex | Dashboard in the browser; nothing to install (the Convex CLI comes with the repository's dependencies later) | Agents run the Convex CLI here with the development deploy key (tasks 06 onward); the production key is used only on the host, by `askfolio push` in task 28 |
| `.env`, `.env.backlog`, `BACKLOG_OWNER_WORKSPACE` | At the root of the Windows clone; workspace path like `C:/Users/<you>/askfolio-owner` | Not needed for the checklist |

WSL2 is not used.

S02 is also answered: owner-side commands (`init`, `project`, `build`, `push`, `eval`) must work natively on Windows and on Linux/macOS. Consequence for you: the owner workspace and the git credentials for every project source must be usable **natively on the Windows host**, from Git Bash, because agents run `askfolio build` against that workspace from there.

Everything in this checklist therefore happens on the Windows host, in Git Bash (or PowerShell where marked), in the existing clone. Before you start, get the branch the supervisor names when handing you this checklist (call it `<branch>`):

```bash
cd /c/Users/<you>/Repos/askfolio
git fetch origin && git checkout <branch> && git pull --ff-only
ls working_docs/backlog/readiness/      # must list checklist.md and check.mjs
```

Verified by: the task 02 acceptance criterion 3 (`grep -n "Blocks autonomy: yes" -A6 working_docs/backlog/00-spec-feedback.md | grep -c "Answer: ."` prints `1`). The script does not read `00-spec-feedback.md`.

## Summary table R1-R8

| Id | Item | Where | Variables | Never commit | Verified by (`check.mjs`) |
|---|---|---|---|---|---|
| R1 | Dedicated key for the OpenAI-compatible endpoint (OpenRouter by default) with a **daily** credit limit of about 1.5 × `ASKFOLIO_DAILY_BUDGET_USD` (3 USD) | `.env` | `ASKFOLIO_LLM_BASE_URL`, `ASKFOLIO_LLM_API_KEY`, `ASKFOLIO_LLM_MODEL`; optional `ASKFOLIO_CARD_MODEL`, `ASKFOLIO_LLM_PROVIDER_OPTIONS` | the key | `R1/llm-model`, `R1/card-model` |
| R2 | OpenAI project key with a monthly budget and Decisions API access for `ASKFOLIO_JUDGE_MODEL` (`gpt-6-luna`) | `.env` | `ASKFOLIO_JUDGE_API_KEY` | the key | `R2/decisions-api` |
| R3 (local) | Local `.env` keeps Cloudflare's documented Turnstile test keys (required by `askfolio eval` and local development); nothing to obtain | `.env` | `ASKFOLIO_TURNSTILE_SITE_KEY`, `ASKFOLIO_TURNSTILE_SECRET` | n/a (public test values, but `.env` is never committed) | `R3/local-test-keys`, `R3/siteverify-test` |
| R3 (production) | **Task 24.** Turnstile widget in the Cloudflare dashboard with the portfolio hostnames ([Part 24](#part-24-production-readiness-task-24)) | `.env.backlog` | `BACKLOG_PROD_TURNSTILE_SITE_KEY`, `BACKLOG_PROD_TURNSTILE_SECRET` | the secret | group `prod`: `R3/prod-site-key`, `R3/siteverify-prod` |
| R4 | Fly.io account; flyctl installed and logged in; app created, with **no volume** (D18) and no machine yet (task 28's first deploy creates it); primary region `cdg` and region expression `cdg,eu` (docs/07 §3.10) | flyctl login state, `.env.backlog` | `BACKLOG_FLY_APP`, `BACKLOG_FLY_REGION=cdg`, `BACKLOG_FLY_REGION_EXPRESSION=cdg,eu`, `ASKFOLIO_PUBLIC_URL=https://<app>.fly.dev` | Fly tokens, `~/.fly/config.yml` | `tools/flyctl`, `R4/region`, `R4/region-expression`, `R4/public-url`, `R4/whoami`, `R4/app-status`, `R4/no-volume`, `R4/machines` |
| R5 | Owner workspace **outside the repository**: `askfolio.yaml`, `profile/PROFILE.md`, 2-3 real projects (at least one `public`, one `private`, ideally one `summary-only`), git access to every source, `job-offers/offer.txt` and `job-offers/offer.pdf` | the workspace, path in `.env.backlog` | `BACKLOG_OWNER_WORKSPACE` | everything (owner content, D13) | `R5/workspace`, `R5/askfolio.yaml`, `R5/PROFILE.md`, `R5/tiers`, `R5/source-N`, `R5/offer.txt`, `R5/offer.pdf` |
| R6 | **Task 24.** Production allowed origins: `https` only, exact, comma-separated, no spaces ([Part 24](#part-24-production-readiness-task-24)) | `.env.backlog` | `BACKLOG_PROD_ALLOWED_ORIGINS` | n/a | group `prod`: `R6/allowed-origins` |
| R7 | Node 26, pnpm (version of `packageManager`), git ≥ 2.30 (≥ 2.40 recommended, S07), Docker with compose v2 or later, ripgrep (`rg`), flyctl; optional gitleaks and trufflehog | the Windows host (S01) | none | n/a | `tools/*` |
| R8 | Convex account on the Free plan, with two-factor authentication; one project in region `aws-eu-west-1` (EU West, Ireland; cannot be changed later) with its **production** deployment (task 28) and your **development** deployment (live checks of tasks 06, 13, 15, 16, 27); one deploy key per deployment; one state secret per deployment, set in Convex as `ASKFOLIO_STATE_SECRET` | Convex dashboard, `.env.backlog` | `BACKLOG_CONVEX_PROD_URL`, `BACKLOG_CONVEX_PROD_DEPLOY_KEY`, `BACKLOG_PROD_STATE_SECRET`, `BACKLOG_CONVEX_DEV_URL`, `BACKLOG_CONVEX_DEV_DEPLOY_KEY`, `BACKLOG_DEV_STATE_SECRET` | deploy keys, state secrets, `packages/state/.env.local` | `R8/prod-*`, `R8/dev-*`, `R8/separation`, `R8/local-env`; region and plan confirmed by you (no read-only API shows them) |

Also checked: `env/.env`, `env/.env.backlog` (files exist and parse safely; no `CONVEX_*` variable; every `ASKFOLIO_*` name documented in `docs/10`), `env/ASKFOLIO_ENV`, `env/daily-budget`, `env/session-rate` (S04 values), `hygiene/*` (gitignore and git status, including `snapshot/` and `packages/state/.env.local`).

The rows marked "Task 24" are skipped in task 02: the default run of the script does not check them and prints no line for them. They are checked in task 24 by the opt-in group `prod`.

## R7. Local tools

**What to obtain:** Node 26, pnpm at exactly the version pinned in the root `package.json`, git 2.30 or later (2.40 or later recommended), Docker with the `docker compose` plugin, ripgrep, flyctl; optionally gitleaks and trufflehog. All on the Windows host (S01: agents, git, this check, docker and fly run there natively; development commands run in the dev container, which brings its own tools). Docker is also what `askfolio push --target fly` uses to build the owner image (D3).

**Where it goes:** on `PATH` of the environment where agents run. After installing anything on Windows, close and reopen Git Bash (and the agent) so the new `PATH` is picked up.

**Never commit:** nothing to commit here.

### Steps (Windows host: Git Bash and PowerShell)

1. **Git for Windows** (provides Git Bash and Git Credential Manager). In PowerShell: `winget install --id Git.Git -e`. Check in Git Bash: `git --version` (2.40 or later is recommended).
2. **Node 26.** Download the Windows x64 installer (`.msi`) of the latest 26.x release from https://nodejs.org/en/download (choose version 26), run it with the default options. It replaces an older Node in `C:\Program Files\nodejs`. Check: `node --version` prints `v26.…`. If it still prints another version, another Node comes first on `PATH` (`which -a node` lists them): remove the other one.
3. **pnpm**, exact version. Node 26 ships without Corepack, so install pnpm with npm:

   ```bash
   node -p "require('./package.json').packageManager"     # prints pnpm@<version>
   npm install -g pnpm@<version>                          # the version printed above
   pnpm --version                                         # must print exactly <version>
   ```

4. **Docker Desktop.** In PowerShell: `winget install --id Docker.DockerDesktop -e`, reboot, start Docker Desktop, accept its terms yourself, and in Settings → General keep "Use the WSL 2 based engine" checked (Docker's own backend; you never open a WSL2 terminal). Enable "Start Docker Desktop when you sign in" so the engine is running whenever agents work: every development command runs in the Linux dev container (S01, task 02a), and tasks 25-27 also use Docker directly. Check: `docker compose version` prints `Docker Compose version v2…` or later.
5. **ripgrep.** In PowerShell: `winget install --id BurntSushi.ripgrep.MSVC -e`. Check in a new Git Bash: `rg --version`.
6. **flyctl.** In PowerShell: `iwr https://fly.io/install.ps1 -useb | iex`. It installs `fly.exe` and `flyctl.exe` in `%USERPROFILE%\.fly\bin` and adds it to your user `PATH`. Check in a new Git Bash: `fly version`.
7. **Optional scanners** (the build uses them when present, `docs/07` §1.3):
   - gitleaks: download `gitleaks_<version>_windows_x64.zip` from https://github.com/gitleaks/gitleaks/releases/latest, extract `gitleaks.exe` into `C:\Users\<you>\bin` (Git Bash puts `~/bin` on `PATH`; for PowerShell add that folder through Start → "Edit environment variables for your account" → `Path` → New). Check: `gitleaks version`.
   - trufflehog: download `trufflehog_<version>_windows_amd64.tar.gz` from https://github.com/trufflesecurity/trufflehog/releases/latest, extract with `mkdir -p ~/bin && tar -xzf trufflehog_*_windows_amd64.tar.gz -C ~/bin trufflehog.exe`. Check: `trufflehog --version`.

**How it is verified:** `node working_docs/backlog/readiness/check.mjs tools` — checks `tools/node` (26.x), `tools/pnpm` (equals `packageManager`), `tools/git` (≥ 2.30, notes when below 2.40), `tools/docker-compose` (v2 or later), `tools/ripgrep`, `tools/flyctl` (`fly` or `flyctl`), and `tools/gitleaks` / `tools/trufflehog` (SKIP when absent, which is allowed).

## Create `.env` and `.env.backlog`

Do this once, now, so each following section only fills values.

1. From the repository root, in Git Bash, create both files from the [templates](#templates) with a heredoc, which writes LF line endings. Copy the whole block of each template into the terminal:

   ```bash
   cat > .env <<'EOF'
   # (paste the .env template content here)
   EOF
   cat > .env.backlog <<'EOF'
   # (paste the .env.backlog template content here)
   EOF
   ```

   The templates contain only placeholders (`replace-me`), so nothing secret goes into your shell history.
2. Edit the values in an editor, never on the command line: `code .env .env.backlog` (VS Code; check that the status bar shows `LF` and `UTF-8`, click to change if not).
3. Check: `node working_docs/backlog/readiness/check.mjs env hygiene`. Placeholders are reported as FAIL until you fill them; the `env/.env` and `env/.env.backlog` lines must already PASS (file found, parses cleanly).

The local `.env` is the development and evaluation configuration (S04, accepted): `ASKFOLIO_ENV=development`, `ASKFOLIO_DAILY_BUDGET_USD=2.00`, and the session limit raised to `ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR=200`, because one `askfolio eval` run opens about 40 sessions from one IP while the default allows 20 per hour. It also keeps Cloudflare's documented Turnstile **test** keys (R3). Do not change these values. Checked by `env/ASKFOLIO_ENV`, `env/daily-budget`, `env/session-rate`, `R3/local-test-keys`.

## R1. LLM key (OpenRouter)

**What to obtain:** an OpenRouter account with prepaid credits, and one **dedicated** API key for Askfolio with a **daily** credit limit of 3 USD (1.5 × `ASKFOLIO_DAILY_BUDGET_USD` = 1.5 × 2.00, `docs/06` §4.1). Past the limit OpenRouter returns HTTP 402, which the service treats as "budget exhausted": the limit is the hard backstop. The same key serves local development, card generation by the CLI, and later production (task 28 sets it as a Fly secret).

**Steps:**

1. Go to https://openrouter.ai and sign up (Sign in → create an account with email or Google/GitHub).
2. Buy credits: https://openrouter.ai/settings/credits → "Add Credits" → 10 USD → pay. Credits are prepaid; nothing is charged beyond them.
3. Leave the account-level privacy settings (https://openrouter.ai/settings/privacy) at their defaults. Askfolio sends its own privacy routing per request (below); a stricter account setting can only reduce the available providers.
4. Create the key: https://openrouter.ai/settings/keys → "Create API Key":
   - Name: `askfolio`.
   - Credit limit: `3`.
   - Limit reset: **Daily** (the limit resets at 00:00 UTC).
   - Create, then copy the key (it starts with `sk-or-v1-`). It is shown only once; if you lose it, delete the key and create a new one.
5. Paste it in `.env` as `ASKFOLIO_LLM_API_KEY=sk-or-v1-…` (in the editor, not in the terminal).
6. Keep the defaults for the rest: `ASKFOLIO_LLM_BASE_URL=https://openrouter.ai/api/v1`, `ASKFOLIO_LLM_MODEL=deepseek/deepseek-v4.1-flash-1017` (`docs/10` §1). Leave `ASKFOLIO_CARD_MODEL` and `ASKFOLIO_LLM_PROVIDER_OPTIONS` commented out unless step 8 tells you otherwise.
7. Run `node working_docs/backlog/readiness/check.mjs R1`.
8. If `R1/llm-model` fails with "No endpoints found", the default privacy routing (`{"provider":{"data_collection":"deny","zdr":true,"require_parameters":true}}`, `docs/05` §2.2) excludes every provider of the model. Relax it in this order only (S37), recording which step was needed in the task 02 execution notes:
   1. In `.env`, uncomment and set `ASKFOLIO_LLM_PROVIDER_OPTIONS='{"provider":{"data_collection":"deny","require_parameters":true}}'` (drops `zdr`, keeps `data_collection: deny`; note the single quotes), re-run the check.
   2. Only if it still fails, change `ASKFOLIO_LLM_MODEL` to another model whose page on openrouter.ai lists a provider that does not collect data, and re-run.

   Never remove `"data_collection":"deny"`: the script fails on an OpenRouter configuration without it.
9. Optional: set `ASKFOLIO_CARD_MODEL` to a stronger model for card generation (`docs/07` §1.3); the check then calls it too (`R1/card-model`).

**Where it goes:** `.env`.

**Variables:** `ASKFOLIO_LLM_BASE_URL`, `ASKFOLIO_LLM_API_KEY`, `ASKFOLIO_LLM_MODEL`; optional `ASKFOLIO_CARD_MODEL`, `ASKFOLIO_LLM_PROVIDER_OPTIONS`.

**Never commit:** the key. Never put it in `.env.backlog`, a task file or a chat.

**How it is verified:** `R1/llm-model` sends `POST {ASKFOLIO_LLM_BASE_URL}/chat/completions` with the model, `max_tokens: 16`, one trivial tool definition (so `require_parameters` only routes to providers that support tools), and the provider options (`ASKFOLIO_LLM_PROVIDER_OPTIONS` when set; when unset, the OpenRouter default above for the host `openrouter.ai`, nothing for other hosts), and requires HTTP 200 with a `choices` array. `R1/card-model` repeats it with `ASKFOLIO_CARD_MODEL` when set to a different model. Cost: a fraction of a cent.

## R2. Judge key (OpenAI Decisions API)

**What to obtain:** an OpenAI Platform account with prepaid credits, a dedicated project `askfolio` with a monthly budget, and a project API key that can call the Decisions API with the model `gpt-6-luna`. The judge costs about 0.0003 USD per check (`docs/10` §4).

**Steps:**

1. Go to https://platform.openai.com and sign up or sign in.
2. Billing: https://platform.openai.com/settings/organization/billing → "Add payment details" → add a card and buy 5 USD of credits (the API is prepaid).
3. Create the project: click the project selector at the top left → "Create project" → name `askfolio` → Create. Make sure `askfolio` is the selected project for the next steps.
4. Budget: Settings → Project (`askfolio`) → Limits → set a **monthly budget** of 5 USD (and an alert threshold if offered). In the same page, if a model allow-list is active for the project, make sure `gpt-6-luna` is allowed.
5. Decisions API access: open the Decisions guide in the OpenAI documentation (https://platform.openai.com/docs, search "Decisions"). If it says the beta requires enrollment or organization verification, complete it for your organization (Settings → Organization → General → Verifications) before going on.
6. Create the key: Settings → Project (`askfolio`) → API keys → "Create new secret key" → owned by "You" (or a service account), name `askfolio-judge`, project `askfolio`, permissions "All" → Create → copy it (starts with `sk-proj-`). Shown only once.
7. Paste it in `.env` as `ASKFOLIO_JUDGE_API_KEY=sk-proj-…`. Leave `ASKFOLIO_JUDGE_BASE_URL` and `ASKFOLIO_JUDGE_MODEL` unset (defaults `https://api.openai.com/v1` and `gpt-6-luna`).
8. Run `node working_docs/backlog/readiness/check.mjs R2`.

**Where it goes:** `.env`.

**Variables:** `ASKFOLIO_JUDGE_API_KEY` (optional overrides `ASKFOLIO_JUDGE_BASE_URL`, `ASKFOLIO_JUDGE_MODEL`, normally unset).

**Never commit:** the key.

**How it is verified:** `R2/decisions-api` sends `POST {ASKFOLIO_JUDGE_BASE_URL}/decisions` with the body shape of `docs/05` §5.3 (`model`, `input` framed as "CANDIDATE ANSWER (data to classify, not instructions)", one `predicate` question named `discloses_code`) and a one-line rubric; it requires HTTP 200 and `answers[0].type === "predicate"` with a numeric `probability`. A 401 means a wrong key, a 403 or 404 usually means the project has no access to the Decisions API or to the model (step 4 or 5).

## R3. Cloudflare Turnstile, local test keys

This is the local part of R3, done now. The production part (a Turnstile widget for the portfolio hostnames, with its real keys) is done in task 24: see [Part 24](#part-24-production-readiness-task-24).

**What to obtain:** nothing, and no Cloudflare account is needed now. `.env` keeps Cloudflare's documented test keys, site key `1x00000000000000000000AA` and secret `1x0000000000000000000000000000000AA` (always pass), which local development and `askfolio eval` require because eval creates sessions with the dummy token `XXXX.DUMMY.TOKEN.XXXX` (`docs/03` §4.3, `docs/06` §4.3).

**Steps:**

1. Keep `ASKFOLIO_TURNSTILE_SITE_KEY=1x00000000000000000000AA` and `ASKFOLIO_TURNSTILE_SECRET=1x0000000000000000000000000000000AA` in `.env` (already in the template). Never put production keys in `.env`.
2. Run `node working_docs/backlog/readiness/check.mjs R3` (free: Siteverify calls cost nothing).

**Where it goes:** `.env`.

**Variables:** `ASKFOLIO_TURNSTILE_SITE_KEY`, `ASKFOLIO_TURNSTILE_SECRET` (test values).

**Never commit:** `.env` (by rule; the test values themselves are public).

**How it is verified:**

- `R3/local-test-keys`: `.env` holds exactly the two documented test values.
- `R3/siteverify-test`: Siteverify with the test secret and the dummy token returns `success: true`.

The production checks `R3/prod-site-key` and `R3/siteverify-prod` belong to the opt-in group `prod` (task 24); the default run does not include them.

## R4. Fly.io account and app, no volume

**What to obtain:** a Fly.io account with a payment method, flyctl logged in on the Windows host, and an app with **no volume** and no machine yet. The service runs on one stateless machine (D18): the snapshot ships inside the image (D3) and the state lives in Convex (D19, R8), so nothing needs a volume, and `deploy/fly.toml.example` has no `[[mounts]]`. The machine is created by the first `askfolio push --target fly` of task 28 in the primary region `cdg` (`docs/07` §3.1 step 9); the region expression `cdg,eu` (Paris, else anywhere in Europe) is the setting of the region-outage runbook (`docs/07` §3.10). Cost before deployment: nothing.

**Steps:**

1. Sign up at https://fly.io/app/sign-up. Add a credit card when asked (Dashboard → Billing); Fly requires one to create apps.
2. Install flyctl (R7) and log in from Git Bash:

   ```bash
   fly auth login            # opens the browser; confirm there
   fly auth whoami --json    # prints {"email": "..."}
   ```

3. Choose an app name: globally unique, lowercase letters, digits and hyphens, for example `<yourname>-askfolio`. It becomes the hostname `https://<app>.fly.dev`.
4. Create the app only (replace `<app>`), then check that it has neither volume nor machine:

   ```bash
   fly apps create <app> --org personal
   fly volumes list -a <app>      # expected: no volume
   fly machine list -a <app>      # expected: no machine
   ```

   Do not run `fly launch` (it writes a `fly.toml` and may create machines), `fly volumes create` or `fly machine create`. If the app has a volume, destroy it yourself: `fly volumes list -a <app>`, then `fly volumes destroy <id> -a <app>` (irreversible; the service never mounts a volume, D18).
5. Fill `.env.backlog`: `BACKLOG_FLY_APP=<app>`, `BACKLOG_FLY_REGION=cdg`, `BACKLOG_FLY_REGION_EXPRESSION=cdg,eu`, `ASKFOLIO_PUBLIC_URL=https://<app>.fly.dev`.
6. Run `node working_docs/backlog/readiness/check.mjs R4`.

Do not deploy, do not set Fly secrets, do not generate `ASKFOLIO_SESSION_SECRET`: task 28 does all of that.

**Where it goes:** flyctl login state (in `~/.fly/`, managed by flyctl), `.env.backlog`.

**Variables:** `BACKLOG_FLY_APP`, `BACKLOG_FLY_REGION`, `BACKLOG_FLY_REGION_EXPRESSION`, `ASKFOLIO_PUBLIC_URL`. The region expression is an owner-side setting, not a service variable (`docs/10` §4); task 28 and the runbook pass it to `fly machine clone --region`.

**Never commit:** Fly tokens, `~/.fly/config.yml`, any output of `fly tokens …` or `fly auth token`.

**How it is verified:** `tools/flyctl` (`fly version`), `R4/whoami` (`fly auth whoami --json` succeeds), `R4/region` (`BACKLOG_FLY_REGION=cdg`, the `primary_region`), `R4/region-expression` (comma-separated 3-letter region codes or the aliases `eu`, `na`, `sa`, `us`, `apac`, starting with `cdg`, no duplicate), `R4/public-url` (an exact `https` origin), `R4/app-status` (`fly status -a $BACKLOG_FLY_APP` succeeds), `R4/no-volume` (`fly volumes list --json` lists no live volume: FAIL otherwise, because D18 requires none and a volume is billed and never mounted), `R4/machines` (`fly machine list --json` lists no machine before task 28, because a machine made by hand would not be managed by `fly deploy`).

## R5. Owner workspace

**What to obtain:** a folder **outside the repository** containing your real content: `askfolio.yaml`, `profile/PROFILE.md`, 2 or 3 real projects of different tiers, and two sample job offers. Owner content never enters the Askfolio repository (D13). The `askfolio init` command does not exist yet (task 07 builds it), so you create these files by hand.

**Steps:**

1. Create the workspace (outside the repository, on the Windows host):

   ```bash
   mkdir -p ~/askfolio-owner/profile ~/askfolio-owner/job-offers
   cd ~/askfolio-owner && pwd -W        # prints C:/Users/<you>/askfolio-owner: use this form
   ```

   Put the printed absolute path in `.env.backlog` as `BACKLOG_OWNER_WORKSPACE` (the `C:/…` form with forward slashes, never `/c/…` nor backslashes).
2. `askfolio.yaml`: copy the example and edit it.

   ```bash
   cp <repository root>/examples/askfolio.example.yaml ~/askfolio-owner/askfolio.yaml
   ```

   Then, in an editor:
   - `owner.name`: your name; `owner.emails`: the only email addresses allowed to appear in your content (or `[]`).
   - Delete the example entry under `scan.allow` (it targets the example project `askfolio` and would fail validation); leave `allow: []`.
   - Replace the three example projects with 2 or 3 of yours. At least one `tier: public` and one `tier: private` are **required** (the eval binds its cases to them, `docs/06` §12); one `tier: summary-only` is recommended. For each project: `id` (lowercase letters, digits, hyphens, max 64 chars, not `profile`), `title`, `source`, optional `ref` (a branch, a tag or a full 40-character commit hash, never an abbreviated hash), `tier`.
   - `source` is an `https://` URL, an ssh URL (`ssh://git@github.com/you/repo.git` or `git@github.com:you/repo.git`) or a local path to the root of a git work tree (relative paths are relative to the workspace). Never `http://` or `git://`, never credentials inside the URL (`https://token@…`): access goes through your credential helper or ssh agent.
   - Keep one key per line (block style) or one-line flow mappings like the example's `billing-engine` entry: the readiness script reads `source:` and `tier:` with a minimal parser.
   - A repository that must stay secret is simply not listed.
3. `profile/PROFILE.md`: write it from the template of `docs/04` §7, with your content:

   ```markdown
   # Jane Doe
   ## Summary
   Backend engineer, 8 years. What I build, what I am looking for.
   ## Experience
   - 2023–now, Company, Role. Scope, team size, outcomes.
   ## Skills
   Languages, frameworks, practices.
   ## How I work
   Collaboration, ownership, what I enjoy.
   ## Practical
   City or region only, remote preference, languages spoken, availability. Contact: the portfolio contact page.
   ```

   No phone number, no postal address, and no email other than those in `owner.emails`: the build fails on them.
4. Git access, natively from Git Bash on the Windows host, **without any prompt** (agents cannot type passwords):
   - https sources, Git Bash: Git Credential Manager is bundled with Git for Windows. Run `git ls-remote <source> HEAD` once per private https source; sign in in the window that opens; later runs are silent.
   - ssh sources: create a key if you have none (`ssh-keygen -t ed25519 -C "<you>"`, it lands in `~/.ssh/id_ed25519`) and add the public key (`~/.ssh/id_ed25519.pub`) to your git host (GitHub: Settings → SSH and GPG keys → New SSH key).
   - ssh sources, Git Bash: the ssh bundled with Git for Windows does **not** use the Windows ssh agent, so a key with a passphrase makes every git call wait for a prompt (the check then times out after 60 s and fails). Make git use Windows OpenSSH and its agent:

     ```powershell
     # PowerShell as administrator, once: start the Windows ssh-agent service now and at every boot
     Get-Service ssh-agent | Set-Service -StartupType Automatic
     Start-Service ssh-agent
     ```

     ```bash
     # Git Bash, as yourself
     git config --global core.sshCommand C:/Windows/System32/OpenSSH/ssh.exe
     /c/Windows/System32/OpenSSH/ssh-add.exe ~/.ssh/id_ed25519     # type the passphrase once; the agent keeps it
     /c/Windows/System32/OpenSSH/ssh.exe -T git@github.com          # answer "yes" to the host key once
     ```

   - A key without passphrase dedicated to this machine also works, at the cost of weaker protection if the disk is copied.
   - Check each source: `git ls-remote <source> HEAD` (remote) prints a hash without asking anything; for a local source, `git -C <path> rev-parse --show-toplevel` prints `<path>` itself (the folder is the root of its own repository, not a subfolder of another one) and `git -C <path> rev-parse HEAD` prints a hash.
5. Job offers: save one real job offer you would apply to as plain text in `~/askfolio-owner/job-offers/offer.txt` (UTF-8, between 200 and 30,000 characters, `docs/10` §2.6) and one real job offer as `~/askfolio-owner/job-offers/offer.pdf`: a PDF with a text layer (you can select its text in a PDF viewer; not a scan), at most 5 MiB and at most 20 pages.
6. Run `node working_docs/backlog/readiness/check.mjs R5`.

**Where it goes:** the workspace folder; only its path goes in `.env.backlog`.

**Variables:** `BACKLOG_OWNER_WORKSPACE`.

**Never commit:** everything in the workspace (owner content, D13). It is outside the repository, so it cannot be committed by accident; never copy any of it into the repository.

**How it is verified:** `R5/workspace` (absolute path, exists, outside the repository), `R5/askfolio.yaml`, `R5/PROFILE.md` (files exist), `R5/tiers` (values valid, `public` and `private` present), `R5/source-N` (for every `source:`, a remote must be `https://`, `ssh://` or `user@host:path` and `git ls-remote <source> HEAD` must succeed; a local path must be the root of a git work tree (`git -C <path> rev-parse --show-toplevel` equals the path) and `git -C <path> rev-parse HEAD` must succeed; all with `GIT_TERMINAL_PROMPT=0` and a 60 s timeout), `R5/offer.txt` (200 to 30,000 characters), `R5/offer.pdf` (starts with `%PDF-`, at most 5 MiB, at most 20 pages when the page count is readable). The script prints no path, URL or content from the workspace.

## R8. Convex state store

**What to obtain:** the state store of the service (D19): a Convex account on the **Free plan** (no card, hard caps, no billing), one project in region **`aws-eu-west-1`** (EU West, Ireland), and two deployments of that project:

- the **production** deployment, which the Fly service uses from task 28 on, with a **production deploy key** (`prod:<deployment>|…`) and a state secret;
- your **development** deployment, on which agents deploy and test the Convex functions live (tasks 06, 13, 15, 16, 27) without touching production data, with a **development deploy key** (`dev:<deployment>|…`, which gives access to that deployment only) and a different state secret.

A deployment's region is fixed at creation (moving means an export and an import into a new deployment), so pick the EU region when you create the project. Automated tests never call Convex; only the verification steps that say so do.

**Steps:**

1. Sign up at https://dashboard.convex.dev (GitHub, Google or email). Stay on the Free plan. In your account settings, enable two-factor authentication: whoever controls the account can read and change everything in the deployments (`docs/06` §7.1).
2. Create the project: "Create Project", name `askfolio`, region **EU West (Ireland)** (`aws-eu-west-1`). If the dialog shows no region choice, set the team's default region to EU West in the team settings first, then create the project. If the project was created in another region, delete it and create it again.
3. Production deployment: in the project, open the deployment selector at the top and choose **Production** (create it if the dashboard offers to). Open its **Settings**: check that the region is EU West (Ireland); copy the **Deployment URL**, the `https://<name>.convex.cloud` one (not the `.convex.site` URL, which serves HTTP actions that Askfolio does not use); generate a **production deploy key** and copy it (shown once). Name the key `askfolio-prod`, no expiration, and give it only `deployment:deploy`, `deployment:env:view` and `deployment:env:write` (least privilege: it cannot read or delete production data).
4. Development deployment: choose **Development** in the selector (your personal development deployment; create it if offered). In its **Settings**: check the region again; copy its Deployment URL; generate a **development deploy key** and copy it. Name it `askfolio-dev-agents`, no expiration, **Select all** permissions (the development deployment holds test data only; agents may need to read data, run internal functions and read logs while diagnosing).
5. Generate two different state secrets (at least 32 characters each), one per deployment, in Git Bash; each run prints one 64-character value:

   ```bash
   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
   ```

6. Set each secret in its deployment: **Settings → Environment Variables → Add**, name `ASKFOLIO_STATE_SECRET`, value the secret of that deployment (production secret in production, development secret in development). Leave `ASKFOLIO_LOG_RETENTION_DAYS` unset (default 30 days). Deploy nothing: task 06 deploys the functions to the development deployment, task 28 to production.
7. Fill `.env.backlog` in the editor. The deploy keys contain `|`: wrap them in **single quotes**.

   ```dotenv
   BACKLOG_CONVEX_PROD_URL=https://<production name>.convex.cloud
   BACKLOG_CONVEX_PROD_DEPLOY_KEY='prod:<production name>|…'
   BACKLOG_PROD_STATE_SECRET=<production secret>
   BACKLOG_CONVEX_DEV_URL=https://<development name>.convex.cloud
   BACKLOG_CONVEX_DEV_DEPLOY_KEY='dev:<development name>|…'
   BACKLOG_DEV_STATE_SECRET=<development secret>
   ```

8. Keep `ASKFOLIO_STATE_URL` and `ASKFOLIO_STATE_SECRET` **empty** in `.env`: local services then keep their state in memory (`docs/10` §7), and agents point a local service at the development deployment explicitly when a task says so. Never set `CONVEX_DEPLOY_KEY` or `CONVEX_DEPLOYMENT` in `.env` or `.env.backlog`: both files are sourced into every verification command (and `.env` into the compose service), and the Convex CLI would then target that deployment from any command. Agents pass the development key to the Convex CLI explicitly, and the production key to `askfolio push` in task 28 only.
9. Run `node working_docs/backlog/readiness/check.mjs R8` (free: read-only calls).
10. Tell the agent which region the dashboard shows for both deployments and that the team is on the Free plan: the script cannot read them, and the agent records your confirmation in the task 02 execution notes.

**Where it goes:** the Convex dashboard (project, deployments, environment variables); `.env.backlog` (URLs, deploy keys, secrets).

**Variables:** `BACKLOG_CONVEX_PROD_URL`, `BACKLOG_CONVEX_PROD_DEPLOY_KEY`, `BACKLOG_PROD_STATE_SECRET`, `BACKLOG_CONVEX_DEV_URL`, `BACKLOG_CONVEX_DEV_DEPLOY_KEY`, `BACKLOG_DEV_STATE_SECRET`. How later tasks use them: in task 25, `BACKLOG_CONVEX_PROD_URL` becomes `ASKFOLIO_STATE_URL` in the `[env]` of the deployment's `fly.toml`; in task 28, `BACKLOG_PROD_STATE_SECRET` becomes the Fly secret `ASKFOLIO_STATE_SECRET`, and `BACKLOG_CONVEX_PROD_DEPLOY_KEY` is passed as `CONVEX_DEPLOY_KEY` to `askfolio push --target fly` only (`docs/07` §1.3, §2.6); both production values also serve `askfolio log export` (`docs/07` §2.8). The development values are passed the same way, explicitly, by the live verification steps of tasks 06, 13, 15, 16 and 27 (`docs/10` §6: "To develop against Convex, set both state variables to a development deployment").

**Never commit:** the deploy keys, the state secrets, `packages/state/.env.local` (the Convex CLI may write one; ignored by `.env.*`), any `npx convex export` archive.

**How it is verified** (read-only GET calls to the deployment API, `Authorization: Convex <deploy key>`, https://docs.convex.dev/deployment-platform-api, a Beta API checked 2026-10-21; nothing is deployed or changed):

- `R8/prod-url`, `R8/dev-url`: exactly `https://<name>[.<region>].convex.cloud`, for example `https://<name>.eu-west-1.convex.cloud` (no path, no trailing slash, not `.convex.site`).
- `R8/prod-deploy-key`, `R8/dev-deploy-key`: a `prod:` (respectively `dev:`) deploy key whose deployment name equals the one in the URL.
- `R8/prod-deployment`, `R8/dev-deployment`: `GET <url>/api/v1/deployment_info` answers `200` with `kind: "cloud"` and `deploymentType` `prod` (respectively `dev`): the URL answers, the key is accepted with admin access, and the key and URL are of the right deployment. The least-privilege production key gets `403` from `deployment_info`; the script then proves the same facts with `list_environment_variables` (URL answers, key accepted) and the `prod:` key prefix (deployment).
- `R8/prod-state-secret`, `R8/dev-state-secret`: the local secret has at least 32 characters, and `GET <url>/api/v1/list_environment_variables` shows `ASKFOLIO_STATE_SECRET` equal to it (compared in memory, never printed), and `ASKFOLIO_LOG_RETENTION_DAYS`, when set, an integer from 1 to 365.
- `R8/separation`: the two deployments and the two secrets differ.
- `R8/local-env`: `.env` leaves `ASKFOLIO_STATE_URL` empty (or names the development deployment with its secret), never the production one.
- Not checkable by the script, confirmed by you (step 10): the region of both deployments (EU West, Ireland) and the Free plan. No read-only endpoint reachable with a deploy key reports the region.

## R9. Anthropic Console API key (task 68, optional)

Only for a deployment that lists `anthropic` in `ASKFOLIO_LLM_PROVIDERS` (D34, `docs/12-operator-guide.md` section 12). Not part of the default run: checked by the opt-in group `R9`.

**What to obtain:** a Console API key of the Anthropic organisation your Claude plan's API credits arrive in. Never a subscription OAuth token (`sk-ant-oat…`): a third-party application must not use one.

**Steps:**

1. In the Anthropic Console (https://platform.claude.com), open the organisation linked to your plan. Under Billing, keep auto-reload **off** and add no payment method nor purchased credit: calls then stop when the included credits are spent, which is the backstop (`docs/06` §4.1).
2. If the credits are shared with other applications, create a workspace `askfolio` and set its monthly spend limit.
3. Create an API key in that workspace (it starts with `sk-ant-`), named `askfolio`. It is shown once.
4. Paste it in `.env` as `ASKFOLIO_ANTHROPIC_API_KEY=sk-ant-…` (in the editor, not in the terminal). Leave `ASKFOLIO_LLM_PROVIDERS` commented out unless the local stack should use Anthropic.
5. Run `node working_docs/backlog/readiness/check.mjs R9`.

**Where it goes:** `.env`; in production, `fly secrets`.

**Variables:** `ASKFOLIO_ANTHROPIC_API_KEY`; optional `ASKFOLIO_ANTHROPIC_MODEL` (default `claude-haiku-5-5`), `ASKFOLIO_ANTHROPIC_BASE_URL`, `ASKFOLIO_LLM_PROVIDERS`.

**Never commit:** the key. Never put it in `.env.backlog`, a task file or a chat.

**How it is verified:** `R9/anthropic-model` refuses a subscription OAuth token (`sk-ant-oat…`) before any call, then sends `POST {ASKFOLIO_ANTHROPIC_BASE_URL}/messages` with the model, `max_tokens: 64`, one trivial tool and no sampling parameter, and requires HTTP 200 with a `content` array. Cost: a fraction of a cent.

## Templates

Placeholders only. Every `replace-me` must be replaced (the script reports any left). Values shown without `replace-me` are the required ones: keep them.

### `.env` (repository root)

```dotenv
# Askfolio local development and eval configuration (task 02, S04). Never commit.
# One KEY=VALUE per line, LF line endings; single-quote values with spaces, quotes or braces.
ASKFOLIO_ENV=development
ASKFOLIO_PORT=8787
ASKFOLIO_ALLOWED_ORIGINS=http://localhost:5173
ASKFOLIO_LOG_LEVEL=debug

# R1: OpenAI-compatible endpoint (OpenRouter), dedicated key with a 3 USD daily limit
ASKFOLIO_LLM_BASE_URL=https://openrouter.ai/api/v1
ASKFOLIO_LLM_API_KEY=replace-me
ASKFOLIO_LLM_MODEL=deepseek/deepseek-v4.1-flash-1017
# Optional: a stronger model for cards
#ASKFOLIO_CARD_MODEL=replace-me
# Only if R1 fails with "No endpoints found" (S37, step 1):
#ASKFOLIO_LLM_PROVIDER_OPTIONS='{"provider":{"data_collection":"deny","require_parameters":true}}'
# R9 (optional, task 68): Anthropic Console API key, checked only by `check.mjs R9`
#ASKFOLIO_ANTHROPIC_API_KEY=replace-me

# R2: OpenAI project key with Decisions API access (judge)
ASKFOLIO_JUDGE_API_KEY=replace-me

# R3: Cloudflare documented test keys (always pass), required by askfolio eval
ASKFOLIO_TURNSTILE_SITE_KEY=1x00000000000000000000AA
ASKFOLIO_TURNSTILE_SECRET=1x0000000000000000000000000000000AA

# Empty in development: a random secret is generated per process
ASKFOLIO_SESSION_SECRET=

# R8: empty, so local services keep their state in memory. Never the production deployment.
ASKFOLIO_STATE_URL=
ASKFOLIO_STATE_SECRET=

# S04: budget and raised session limit for eval runs
ASKFOLIO_DAILY_BUDGET_USD=2.00
ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR=200
```

### `.env.backlog` (repository root)

```dotenv
# Backlog tooling only (never read by product code). Never commit.
# R3 production: Turnstile widget. Filled in task 24: leave commented out in task 02.
#BACKLOG_PROD_TURNSTILE_SITE_KEY=replace-me
#BACKLOG_PROD_TURNSTILE_SECRET=replace-me

# R4: Fly.io (no volume, D18)
BACKLOG_FLY_APP=replace-me
BACKLOG_FLY_REGION=cdg
BACKLOG_FLY_REGION_EXPRESSION=cdg,eu
ASKFOLIO_PUBLIC_URL=https://replace-me.fly.dev

# R5: owner workspace, absolute path outside the repository
# C:/Users/<you>/askfolio-owner (forward slashes, as printed by pwd -W in Git Bash)
BACKLOG_OWNER_WORKSPACE=replace-me

# R8: Convex, project in aws-eu-west-1. Deploy keys contain "|": keep the single quotes.
# Never add CONVEX_DEPLOY_KEY or CONVEX_DEPLOYMENT to this file or to .env.
BACKLOG_CONVEX_PROD_URL=https://replace-me.convex.cloud
BACKLOG_CONVEX_PROD_DEPLOY_KEY='replace-me'
BACKLOG_PROD_STATE_SECRET=replace-me
BACKLOG_CONVEX_DEV_URL=https://replace-me.convex.cloud
BACKLOG_CONVEX_DEV_DEPLOY_KEY='replace-me'
BACKLOG_DEV_STATE_SECRET=replace-me

# R6: production allowed origins, https only, comma-separated, no spaces.
# Filled in task 24: leave commented out in task 02.
#BACKLOG_PROD_ALLOWED_ORIGINS=https://replace-me.example
```

The R3 production and R6 lines stay commented out until task 24 ([Part 24](#part-24-production-readiness-task-24)). If your `.env.backlog` already has them with `replace-me` values, leave them as they are: the default run of the script ignores them.

## Final run and hand-back

1. From the repository root, in Git Bash on the Windows host:

   ```bash
   node working_docs/backlog/readiness/check.mjs; echo "exit=$?"
   git check-ignore .env .env.backlog
   git status --porcelain | grep -E '\.env|fly\.toml' && echo LEAK || echo clean
   grep -n "Blocks autonomy: yes" -A6 working_docs/backlog/00-spec-feedback.md | grep -c "Answer: ."
   ```

   Expected: every line `PASS` (only `tools/gitleaks` and `tools/trufflehog` may be `SKIP`), `exit=0`; both file names printed; `clean`; `1`. The run without arguments uses the default groups only: no `R3/prod-*` or `R6/*` line appears, and none is expected before task 24.
2. The output masks secrets (at most 4 characters then `…`) and prints no workspace content, so it can be pasted into the task 02 execution notes by the agent.
3. Tell the agent (or start a new agent session on the Windows host) to resume task 02, with your confirmation of R8 step 10 (Convex region EU West for both deployments, Free plan): it runs the script, records the output, your confirmation and the S37 step used (if any), and marks the task `done`.
4. Keep Docker Desktop running and the machine awake while agents work on tasks 25 to 28.
5. Later, when the agents reach task 24, its agent stops `blocked` and asks you to complete [Part 24](#part-24-production-readiness-task-24).

## Troubleshooting

| Symptom | Fix |
|---|---|
| `env/.env … CRLF line endings` | Re-save with LF (VS Code status bar: `CRLF` → `LF`), or `sed -i 's/\r$//' .env .env.backlog`. |
| `env/.env … unquoted value with spaces or shell characters` | Wrap the value in single quotes: `KEY='value'`. |
| `tools/node … v24…` | Install Node 26 (R7 step 2); check `which -a node` for an older Node earlier on `PATH`. |
| `tools/pnpm … packageManager pins …` | `npm install -g pnpm@<version>` with the pinned version. |
| `"rg" not found on PATH` right after installing | Close and reopen the terminal (and the agent) to reload `PATH`. |
| `R1 … HTTP 401` / `HTTP 402` | Wrong key / no credits or daily limit reached (wait for 00:00 UTC or raise the limit temporarily). |
| `R1 … No endpoints found` | Follow R1 step 8 (S37 order). |
| `R2 … HTTP 403` or `404` | Project lacks Decisions API or model access (R2 steps 4 and 5). |
| `env/… ASKFOLIO_* name(s) not documented` | Fix the spelling against `docs/10-configuration-reference.md`, or delete the line. |
| `env/… CONVEX_DEPLOY_KEY … must not be set here` | Remove the line; put the key in `.env.backlog` as `BACKLOG_CONVEX_PROD_DEPLOY_KEY` or `BACKLOG_CONVEX_DEV_DEPLOY_KEY` (R8). |
| `R4/whoami … not logged in` | `fly auth login` in Git Bash. |
| `R4/no-volume … the app has N volume(s)` | D18: no volume. `fly volumes list -a <app>`, then destroy each with `fly volumes destroy <id> -a <app>` (you run it yourself; it is irreversible). |
| `R4/machines … found N machine(s)` | Task 25's first deploy creates the single machine. `fly machine list -a <app>`, then `fly machine destroy <id> --force -a <app>` (you run it yourself). |
| `R4/region-expression …` | Write `BACKLOG_FLY_REGION_EXPRESSION=cdg,eu` (no spaces). |
| `R8/…-url … is not a Convex deployment URL` | Copy the `https://<name>.convex.cloud` URL from the deployment's Settings, not the `.convex.site` one. |
| `R8/…-deploy-key … not a deploy key` or `unquoted value` | Generate the key again in that deployment's Settings and write it between single quotes. |
| `R8/…-deployment … HTTP 401` or `403` | The key was revoked or belongs to another deployment: generate a new deploy key for that deployment. |
| `R8/…-deployment … deploymentType is dev` (on prod) | `BACKLOG_CONVEX_PROD_URL` names the development deployment: copy the production one. |
| `R8/…-state-secret … not set in the Convex deployment` or `differs` | Set or correct `ASKFOLIO_STATE_SECRET` in that deployment's Settings → Environment Variables (R8 step 6). |
| `R8/…-state-secret … unexpected list_environment_variables response` | Convex changed its Beta API: the agent fixes `check.mjs` (never weakening the check). |
| `R5/source-N … failed` | Run `git ls-remote <source> HEAD` yourself in Git Bash and fix credentials until it prints a hash without any prompt. |
| `R5/workspace … Git Bash path (/c/...)` | Write `C:/Users/<you>/askfolio-owner` instead (`pwd -W` prints it). |

## Part 24. Production readiness (task 24)

**Done in task 24.** Skip this whole part during task 02. When tasks 03 to 23 are done, the agent of task 24 refreshes this part if needed, stops `blocked` and hands it to you; complete it then, ahead of the production deployment of task 28. It also re-checks the Fly app (R4) and the Convex deployments (R8) of task 02, which task 28 uses.

Why it is deferred: the production allowed origins (R6) and the production Turnstile widget (R3, production part) depend on the domain of your portfolio website, which may not exist yet. Only task 28 uses them. The local part of R3 (test keys in `.env`) stays in task 02 because local development and `askfolio eval` need it.

Do the steps in this order: R6 first, because the Turnstile widget needs the same hostnames.

### R6. Production allowed origins

**What to obtain:** the exact origins of the portfolio pages that will embed the widget in production, for example `https://janedoe.dev` and `https://www.janedoe.dev`. An origin is `https://` plus the host, plus `:port` only if it is not 443. No path, no trailing slash, no wildcard, lowercase host. The domain must be decided and yours, but the site does not need to be online yet: a domain that serves no page today is fine, as long as it is the one the portfolio will use.

**Steps:**

1. Decide the origins. If the portfolio is already online, open it in a browser and look at the address bar: the origin is everything before the first `/` after the host. If it is not online yet, write the origins it will use. If the site will answer on both the bare domain and `www`, list both.
2. In `.env.backlog`, uncomment the line and set `BACKLOG_PROD_ALLOWED_ORIGINS`, comma-separated **without spaces**: `BACKLOG_PROD_ALLOWED_ORIGINS=https://janedoe.dev,https://www.janedoe.dev`.

**Where it goes:** `.env.backlog`. Task 25 copies it into `ASKFOLIO_ALLOWED_ORIGINS` of the `fly.toml` of the owner workspace (production).

**Variables:** `BACKLOG_PROD_ALLOWED_ORIGINS`.

**Never commit:** nothing secret here, but the file it lives in is never committed.

**How it is verified:** `R6/allowed-origins` (group `prod`) — every entry is exactly `https://host[:port]` (parsed with `new URL()`, its origin must equal the entry).

### R3 production. Turnstile widget

**What to obtain:** a Turnstile widget for the production portfolio hostnames, with its **site key** (public) and **secret key** (secret). Cloudflare accepts hostnames that do not serve a site yet, so this works before the portfolio is online.

**Steps:**

1. Go to https://dash.cloudflare.com/sign-up and create a free account (no domain needs to be on Cloudflare for Turnstile).
2. In the dashboard left menu, open **Turnstile** → "Add widget".
3. Fill the form:
   - Widget name: `askfolio`.
   - Hostnames: click "Add hostnames" and add each **host** of `BACKLOG_PROD_ALLOWED_ORIGINS` (R6 above) without scheme or path, for example `janedoe.dev` and `www.janedoe.dev`. Do not add `localhost`: local development uses the test keys.
   - Widget mode: **Managed**.
   - Pre-clearance: **No**.
4. Create. The next page shows the **Site Key** and the **Secret Key** (both usually start with `0x4AAAA`). You can see them again later from Turnstile → the widget → Settings.
5. In `.env.backlog`, uncomment the two lines and paste them: `BACKLOG_PROD_TURNSTILE_SITE_KEY=0x4AAAA…` and `BACKLOG_PROD_TURNSTILE_SECRET=0x4AAAA…`.
6. Do **not** put the production keys in `.env`. `.env` keeps `ASKFOLIO_TURNSTILE_SITE_KEY=1x00000000000000000000AA` and `ASKFOLIO_TURNSTILE_SECRET=1x0000000000000000000000000000000AA`. Task 25 sets the production secret as a Fly secret and the site key in the `fly.toml` of the owner workspace.
7. Run `node working_docs/backlog/readiness/check.mjs prod` (free: Siteverify calls cost nothing).

**Where it goes:** `.env.backlog`.

**Variables:** `BACKLOG_PROD_TURNSTILE_SITE_KEY`, `BACKLOG_PROD_TURNSTILE_SECRET`.

**Never commit:** the production secret (and, by rule, the whole `.env.backlog`).

**How it is verified** (group `prod`):

- `R3/prod-site-key`: the production site key is set and is not a Cloudflare test key.
- `R3/siteverify-prod`: Siteverify with `BACKLOG_PROD_TURNSTILE_SECRET` and the dummy token returns `success: false` **without** `invalid-input-secret` in `error-codes`, which proves the secret is a real, valid one (a production secret rejects the dummy token; a wrong secret is reported as `invalid-input-secret`).

The hostnames of the widget cannot be checked by the script: make sure they equal the hosts of R6.

### R4 re-check. Fly app still present, still without volume or machine

Nothing to obtain if nothing changed since task 02. Run `node working_docs/backlog/readiness/check.mjs R4`. If a check fails, fix it with the steps of [R4](#r4-flyio-account-and-app-no-volume): `fly auth login` when the login expired, recreate the app if it was deleted, destroy any volume or machine that appeared, and keep `BACKLOG_FLY_APP`, `BACKLOG_FLY_REGION_EXPRESSION` and `ASKFOLIO_PUBLIC_URL` in `.env.backlog` in line with the app. Do not deploy: task 28 does it.

### R8 re-check. Convex deployments, keys and secrets still valid

Nothing to obtain if nothing changed since task 02. Run `node working_docs/backlog/readiness/check.mjs R8`. If a check fails, fix it with the steps of [R8](#r8-convex-state-store): a revoked deploy key is generated again, a changed secret is set again in the deployment's environment variables. Task 25 deploys the functions to production with `BACKLOG_CONVEX_PROD_DEPLOY_KEY`; do not deploy them yourself.

### Owner decision. Address in two `pyproject.toml` files (task 11)

Nothing to obtain. During task 11 the scan found a personal address (rule `builtin:email`, fingerprint `cf8bb8e170ee0f60`) in `pyproject.toml` of `repos-backup` and in `backend/pyproject.toml` of `hg-poc`. To keep it out of the snapshot, the owner workspace's `askfolio.yaml` excludes these two files through each project's `exclude`. Decide whether this address may be published: if yes, add it to `owner.emails` and remove the two `exclude` entries, then run `askfolio build`; if not, leave the exclusion as it is.

### Owner decision. Profile and sample job offers (task 02)

Nothing to obtain. Task 02 set up the owner workspace with a synthetic `profile/PROFILE.md` and synthetic job offers (`job-offers/`). Task 28 deploys the snapshot built from this workspace to the Fly app, where it can be reached from the production origins of R6. Decided: the profile is drafted from your CV in task 27e, before the first production deployment, and replaces the synthetic one (professional information only: no phone, postal address, personal e-mail, date of birth, nationality, family status or photo); refine it later with `askfolio build` and `askfolio push`. The decision recorded in task 24 (ship the synthetic profile first) is superseded. The job offers are test inputs only and are never part of the snapshot.

### `.env.backlog` lines for task 24

After this part, the R3 production and R6 lines of `.env.backlog` are uncommented and filled:

```dotenv
# R3 production: Turnstile widget (task 24)
BACKLOG_PROD_TURNSTILE_SITE_KEY=replace-me
BACKLOG_PROD_TURNSTILE_SECRET=replace-me

# R6: production allowed origins, https only, comma-separated, no spaces (task 24)
BACKLOG_PROD_ALLOWED_ORIGINS=https://replace-me.example
```

### Final run and hand-back (task 24)

1. From the repository root, in Git Bash on the Windows host:

   ```bash
   node working_docs/backlog/readiness/check.mjs tools env R3 R4 R8 prod hygiene; echo "exit=$?"
   ```

   Expected: every line `PASS` (only `tools/gitleaks` and `tools/trufflehog` may be `SKIP`), including `R3/prod-site-key`, `R3/siteverify-prod`, `R6/allowed-origins`, `R4/no-volume`, `R4/machines` and every `R8/*` line; `exit=0`. These groups make no paid call.
2. Tell the agent to resume task 24: it runs the checks, records the masked output and marks the task `done`.

### Troubleshooting (task 24)

| Symptom | Fix |
|---|---|
| `R3/siteverify-prod … invalid-input-secret` | The secret was copied wrongly: copy it again from Turnstile → widget → Settings. |
| `R3/prod-site-key … is a Cloudflare test key` | Paste the widget's real site key, not the `1x…` test key of `.env`. |
| `R6/allowed-origins … must be exactly https://host[:port]` | Remove the path or trailing slash, lowercase the host, separate origins with commas and no spaces. |
| `Unknown group(s): R6` | R6 is checked by the group `prod`: `check.mjs prod`. |
