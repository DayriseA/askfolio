# Readiness checklist (backlog tasks 02 and 19a)

This is the checklist the owner completes so that AI agents can run the V1 backlog without a human. It gathers every account, key, tool and piece of personal content the backlog needs, says exactly where each one goes, and proves everything works with one command: `node working_docs/backlog/readiness/check.mjs`.

It is completed in two sittings:

- **Now, in task 02:** Part 0 to [Final run and hand-back](#final-run-and-hand-back). After it, agents run tasks 03 to 19 without a human. The command without arguments runs the default groups; it does not check anything of the second sitting.
- **Later, in task 19a** (right before the Fly deployment of task 20): [Part 19a. Production readiness](#part-19a-production-readiness-task-19a-not-now), the production allowed origins (R6) and the production Turnstile widget (R3, production part), which need the portfolio's domain, plus a re-check of the Fly app (R4). The agent of task 19a stops and hands you that part; skip it now. It is checked by the opt-in group `prod`.

It assumes you have never used OpenRouter, the OpenAI Decisions API, Cloudflare Turnstile or Fly.io. Follow the parts in order. Budget about two hours now (and about 15 minutes for Part 19a later), and about 20 USD of prepaid credit (10 USD OpenRouter, 5 USD OpenAI, a card on file at Fly.io; actual spend during the backlog is a few dollars).

## Contents

- [Part 0. Ground rules](#part-0-ground-rules)
- [Part 1. S01 is answered: where agents run](#part-1-s01-is-answered-where-agents-run)
- [Summary table R1-R7](#summary-table-r1-r7)
- [R7. Local tools](#r7-local-tools)
- [Create `.env` and `.env.backlog`](#create-env-and-envbacklog)
- [R1. LLM key (OpenRouter)](#r1-llm-key-openrouter)
- [R2. Judge key (OpenAI Decisions API)](#r2-judge-key-openai-decisions-api)
- [R3. Cloudflare Turnstile, local test keys](#r3-cloudflare-turnstile-local-test-keys)
- [R4. Fly.io account, app and volume](#r4-flyio-account-app-and-volume)
- [R5. Owner workspace](#r5-owner-workspace)
- [Templates](#templates)
- [Final run and hand-back](#final-run-and-hand-back)
- [Troubleshooting](#troubleshooting)
- [Part 19a. Production readiness (task 19a, not now)](#part-19a-production-readiness-task-19a-not-now): R6, R3 production, R4 re-check

## Part 0. Ground rules

1. **Never commit a secret or personal content.** The following must never be committed, pasted into a task file, into `00-spec-feedback.md`, into a commit message, or into a chat with an AI agent:
   - `.env` and `.env.backlog` (repository root);
   - `deploy/fly.toml` (generated later by task 20);
   - `data/` and `.askfolio/` directories;
   - the owner workspace (it lives **outside** the repository, decision D13);
   - flyctl login state (`~/.fly/config.yml`) and any Fly token;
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
6. You can re-run the check at any time, and limit it to some groups to avoid paid calls while you work: `node working_docs/backlog/readiness/check.mjs tools env R3 R4 R5 hygiene`. Default groups (run when no group is named, task 02): `tools`, `env`, `R1`, `R2`, `R3` (local test keys only), `R4`, `R5`, `hygiene`. Opt-in group (run only when named, task 19a): `prod`, which holds the production checks `R3/prod-site-key`, `R3/siteverify-prod` and `R6/allowed-origins`. Only `R1` and `R2` cost money (fractions of a cent).

## Part 1. S01 is answered: where agents run

S01 (`working_docs/backlog/00-spec-feedback.md`, section "Execution environment and platform") is answered by the owner (2026-10-21): a **hybrid** model on this Windows machine. Nothing to answer here; read it so you know where each thing below must exist.

| | Windows host, native (Git Bash, PowerShell) | Linux dev container (`deploy/dev/`, task 02a) |
|---|---|---|
| What runs there | Agents themselves; git; this readiness check (`check.mjs`); `docker` and `fly` commands; work that needs the owner workspace or the owner's git credentials (tasks 09, 22); the S02 owner-side CLI checks | Every development command: install, lint, typecheck, test, build, task verification, through `node scripts/container.mjs` (`node:26-bookworm-slim`, pnpm of `packageManager`, git, ripgrep, user `node`) |
| Where the repository lives | Where it is now (`C:\Users\<you>\Repos\askfolio`) | The same clone, mounted into the container |
| POSIX-only tests (directory `fsync`, `0444`/`0555` modes, `O_NOFOLLOW`, symlink fixtures, `SIGTERM`) | Not run here | Run for real (Linux) |
| Tools to install (R7) | Windows versions, "Git Bash" commands below | Nothing: the container image provides them; it needs Docker Desktop running on the host |
| Git credentials for the owner's repositories | Git Credential Manager (bundled with Git for Windows) for https; for ssh, the Windows OpenSSH agent with `core.sshCommand` pointing git at Windows OpenSSH (R5 step 4) | Not needed |
| flyctl login | `fly auth login` in Git Bash | Not needed |
| `.env`, `.env.backlog`, `BACKLOG_OWNER_WORKSPACE` | At the root of the Windows clone; workspace path like `C:/Users/<you>/askfolio-owner` | Not needed for the checklist |

WSL2 is not used: ignore any older instruction that mentions it.

S02 is also answered: owner-side commands (`init`, `project`, `build`, `push`, `eval`) must work natively on Windows and on Linux/macOS. Consequence for you: the owner workspace and the git credentials for every project source must be usable **natively on the Windows host**, from Git Bash, because agents run `askfolio build` against that workspace from there.

Everything in this checklist therefore happens on the Windows host, in Git Bash (or PowerShell where marked), in the existing clone. Before you start, get the branch the supervisor names when handing you this checklist (call it `<branch>`):

```bash
cd /c/Users/<you>/Repos/askfolio
git fetch origin && git checkout <branch> && git pull --ff-only
ls working_docs/backlog/readiness/      # must list checklist.md and check.mjs
```

Verified by: the task 02 acceptance criterion 3 (`grep -n "Blocks autonomy: yes" -A6 working_docs/backlog/00-spec-feedback.md | grep -c "Answer: ."` prints `1`). The script does not read `00-spec-feedback.md`.

## Summary table R1-R7

| Id | Item | Where | Variables | Never commit | Verified by (`check.mjs`) |
|---|---|---|---|---|---|
| R1 | Dedicated key for the OpenAI-compatible endpoint (OpenRouter by default) with a **daily** credit limit of about 1.5 × `ASKFOLIO_DAILY_BUDGET_USD` (3 USD) | `.env` | `ASKFOLIO_LLM_BASE_URL`, `ASKFOLIO_LLM_API_KEY`, `ASKFOLIO_LLM_MODEL`; optional `ASKFOLIO_CARD_MODEL`, `ASKFOLIO_LLM_PROVIDER_OPTIONS` | the key | `R1/llm-model`, `R1/card-model` |
| R2 | OpenAI project key with a monthly budget and Decisions API access for `ASKFOLIO_JUDGE_MODEL` (`gpt-6-luna`) | `.env` | `ASKFOLIO_JUDGE_API_KEY` | the key | `R2/decisions-api` |
| R3 (local) | Local `.env` keeps Cloudflare's documented Turnstile test keys (required by `askfolio eval` and local development); nothing to obtain | `.env` | `ASKFOLIO_TURNSTILE_SITE_KEY`, `ASKFOLIO_TURNSTILE_SECRET` | n/a (public test values, but `.env` is never committed) | `R3/local-test-keys`, `R3/siteverify-test` |
| R3 (production) | **Task 19a, not now.** Turnstile widget in the Cloudflare dashboard with the portfolio hostnames ([Part 19a](#part-19a-production-readiness-task-19a-not-now)) | `.env.backlog` | `BACKLOG_PROD_TURNSTILE_SITE_KEY`, `BACKLOG_PROD_TURNSTILE_SECRET` | the secret | group `prod`: `R3/prod-site-key`, `R3/siteverify-prod` |
| R4 | Fly.io account; flyctl installed and logged in; app created; one 1 GB volume `askfolio_data` in `cdg` | flyctl login state, `.env.backlog` | `BACKLOG_FLY_APP`, `BACKLOG_FLY_REGION=cdg`, `ASKFOLIO_PUBLIC_URL=https://<app>.fly.dev` | Fly tokens, `~/.fly/config.yml` | `tools/flyctl`, `R4/region`, `R4/public-url`, `R4/whoami`, `R4/app-status`, `R4/volume` |
| R5 | Owner workspace **outside the repository**: `askfolio.yaml`, `profile/PROFILE.md`, 2-3 real projects (at least one `public`, one `private`, ideally one `summary-only`), git access to every source, `job-offers/offer.txt` and `job-offers/offer.pdf` | the workspace, path in `.env.backlog` | `BACKLOG_OWNER_WORKSPACE` | everything (owner content, D13) | `R5/workspace`, `R5/askfolio.yaml`, `R5/PROFILE.md`, `R5/tiers`, `R5/source-N`, `R5/offer.txt`, `R5/offer.pdf` |
| R6 | **Task 19a, not now.** Production allowed origins: `https` only, exact, comma-separated, no spaces ([Part 19a](#part-19a-production-readiness-task-19a-not-now)) | `.env.backlog` | `BACKLOG_PROD_ALLOWED_ORIGINS` | n/a | group `prod`: `R6/allowed-origins` |
| R7 | Node 26, pnpm (version of `packageManager`), git ≥ 2.30 (≥ 2.40 recommended, S07), Docker with compose v2 or later, ripgrep (`rg`), flyctl; optional gitleaks and trufflehog | the Windows host (S01) | none | n/a | `tools/*` |

Also checked: `env/.env`, `env/.env.backlog` (files exist and parse safely), `env/ASKFOLIO_ENV`, `env/daily-budget`, `env/session-rate` (S04 values), `hygiene/*` (gitignore and git status).

The rows marked "Task 19a, not now" are skipped in task 02: the default run of the script does not check them and prints no line for them. They are checked in task 19a by the opt-in group `prod`.

## R7. Local tools

**What to obtain:** Node 26, pnpm at exactly the version pinned in the root `package.json`, git 2.30 or later (2.40 or later recommended), Docker with the `docker compose` plugin, ripgrep, flyctl; optionally gitleaks and trufflehog. All on the Windows host (S01: agents, git, this check, docker and fly run there natively; development commands run in the dev container, which brings its own tools).

**Where it goes:** on `PATH` of the environment where agents run. After installing anything on Windows, close and reopen Git Bash (and the agent) so the new `PATH` is picked up.

**Never commit:** nothing to commit here.

### Steps (Windows host: Git Bash and PowerShell)

1. **Git for Windows** (provides Git Bash and Git Credential Manager). In PowerShell: `winget install --id Git.Git -e`. Check in Git Bash: `git --version` (2.40 or later is recommended).
2. **Node 26.** Download the Windows x64 installer (`.msi`) of the latest 26.x release from https://nodejs.org/en/download (choose version 26), run it with the default options. It replaces an older Node in `C:\Program Files\nodejs`. Check: `node --version` prints `v26.…`. If it still prints another version, another Node comes first on `PATH` (`which -a node` lists them): remove the other one.
3. **pnpm**, exact version. Node 26 no longer ships Corepack, so install pnpm with npm:

   ```bash
   node -p "require('./package.json').packageManager"     # prints pnpm@<version>
   npm install -g pnpm@<version>                          # the version printed above
   pnpm --version                                         # must print exactly <version>
   ```

4. **Docker Desktop.** In PowerShell: `winget install --id Docker.DockerDesktop -e`, reboot, start Docker Desktop, accept its terms yourself, and in Settings → General keep "Use the WSL 2 based engine" checked (Docker's own backend; you never open a WSL2 terminal). Enable "Start Docker Desktop when you sign in" so the engine is running whenever agents work: every development command runs in the Linux dev container (S01, task 02a), and tasks 20-22 also use Docker directly. Check: `docker compose version` prints `Docker Compose version v2…` or later.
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

**What to obtain:** an OpenRouter account with prepaid credits, and one **dedicated** API key for Askfolio with a **daily** credit limit of 3 USD (1.5 × `ASKFOLIO_DAILY_BUDGET_USD` = 1.5 × 2.00, `docs/06` §4.1). Past the limit OpenRouter returns HTTP 402, which the service treats as "budget exhausted": the limit is the hard backstop. The same key serves local development, card generation by the CLI, and later production (task 20 sets it as a Fly secret).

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

This is the local part of R3, done now. The production part (a Turnstile widget for the portfolio hostnames, with its real keys) is done in task 19a, not now: see [Part 19a](#part-19a-production-readiness-task-19a-not-now).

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

The production checks `R3/prod-site-key` and `R3/siteverify-prod` belong to the opt-in group `prod` (task 19a); the default run does not include them.

## R4. Fly.io account, app and volume

**What to obtain:** a Fly.io account with a payment method, flyctl logged in on the Windows host, an app (no machine yet; task 20 deploys), and exactly one volume named `askfolio_data` of 1 GB in Paris (`cdg`), as decided in D18 and encoded in `deploy/fly.toml.example` (`[[mounts]] source = "askfolio_data"`). Cost before deployment: about 0.15 USD a month for the volume.

**Steps:**

1. Sign up at https://fly.io/app/sign-up. Add a credit card when asked (Dashboard → Billing); Fly requires one to create apps and volumes.
2. Install flyctl (R7) and log in from Git Bash:

   ```bash
   fly auth login            # opens the browser; confirm there
   fly auth whoami --json    # prints {"email": "..."}
   ```

3. Choose an app name: globally unique, lowercase letters, digits and hyphens, for example `<yourname>-askfolio`. It becomes the hostname `https://<app>.fly.dev`.
4. Create the app and the volume (replace `<app>`):

   ```bash
   fly apps create <app> --org personal
   fly volumes create askfolio_data --region cdg --size 1 --vm-size shared-cpu-1x -a <app> --yes
   fly volumes list -a <app>
   ```

   Without `--yes`, flyctl warns that a single volume is pinned to one host and asks for confirmation: answering yes is correct, the single volume is intended (D18: one machine, SQLite needs a single instance). `--vm-size shared-cpu-1x` makes Fly place the volume on a host that can also run the machine size task 20 deploys (D18). Do not create a second volume.
5. Fill `.env.backlog`: `BACKLOG_FLY_APP=<app>`, `BACKLOG_FLY_REGION=cdg`, `ASKFOLIO_PUBLIC_URL=https://<app>.fly.dev`.
6. Run `node working_docs/backlog/readiness/check.mjs R4`.

Do not deploy, do not set Fly secrets, do not generate `ASKFOLIO_SESSION_SECRET`: task 20 does all of that.

**Where it goes:** flyctl login state (in `~/.fly/`, managed by flyctl), `.env.backlog`.

**Variables:** `BACKLOG_FLY_APP`, `BACKLOG_FLY_REGION`, `ASKFOLIO_PUBLIC_URL`.

**Never commit:** Fly tokens, `~/.fly/config.yml`, any output of `fly tokens …` or `fly auth token`.

**How it is verified:** `tools/flyctl` (`fly version`), `R4/whoami` (`fly auth whoami --json` succeeds), `R4/region` (`BACKLOG_FLY_REGION=cdg`), `R4/public-url` (an exact `https` origin), `R4/app-status` (`fly status -a $BACKLOG_FLY_APP` succeeds), `R4/volume` (`fly volumes list -a $BACKLOG_FLY_APP --json` lists exactly one live volume, named `askfolio_data`, in `cdg`, of 1 to 3 GB).

## R5. Owner workspace

**What to obtain:** a folder **outside the repository** containing your real content: `askfolio.yaml`, `profile/PROFILE.md`, 2 or 3 real projects of different tiers, and two sample job offers. Owner content never enters the Askfolio repository (D13). The `askfolio init` command does not exist yet (task 05 builds it), so you create these files by hand.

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

## Templates

Placeholders only. Every `replace-me` must be replaced (the script reports any left). Values shown without `replace-me` are the required ones: keep them.

### `.env` (repository root)

```dotenv
# Askfolio local development and eval configuration (task 02, S04). Never commit.
# One KEY=VALUE per line, LF line endings; single-quote values with spaces, quotes or braces.
ASKFOLIO_ENV=development
ASKFOLIO_DATA_DIR=/data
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

# R2: OpenAI project key with Decisions API access (judge)
ASKFOLIO_JUDGE_API_KEY=replace-me

# R3: Cloudflare documented test keys (always pass), required by askfolio eval
ASKFOLIO_TURNSTILE_SITE_KEY=1x00000000000000000000AA
ASKFOLIO_TURNSTILE_SECRET=1x0000000000000000000000000000000AA

# Empty in development: a random secret is generated per process
ASKFOLIO_SESSION_SECRET=

# S04: budget and raised session limit for eval runs
ASKFOLIO_DAILY_BUDGET_USD=2.00
ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR=200
```

### `.env.backlog` (repository root)

```dotenv
# Backlog tooling only (never read by product code). Never commit.
# R3 production: Turnstile widget. Filled in task 19a: leave commented out in task 02.
#BACKLOG_PROD_TURNSTILE_SITE_KEY=replace-me
#BACKLOG_PROD_TURNSTILE_SECRET=replace-me

# R4: Fly.io
BACKLOG_FLY_APP=replace-me
BACKLOG_FLY_REGION=cdg
ASKFOLIO_PUBLIC_URL=https://replace-me.fly.dev

# R5: owner workspace, absolute path outside the repository
# C:/Users/<you>/askfolio-owner (forward slashes, as printed by pwd -W in Git Bash)
BACKLOG_OWNER_WORKSPACE=replace-me

# R6: production allowed origins, https only, comma-separated, no spaces.
# Filled in task 19a: leave commented out in task 02.
#BACKLOG_PROD_ALLOWED_ORIGINS=https://replace-me.example
```

The R3 production and R6 lines stay commented out until task 19a ([Part 19a](#part-19a-production-readiness-task-19a-not-now)). If your `.env.backlog` already has them with `replace-me` values, leave them as they are: the default run of the script ignores them.

## Final run and hand-back

1. From the repository root, in Git Bash on the Windows host:

   ```bash
   node working_docs/backlog/readiness/check.mjs; echo "exit=$?"
   git check-ignore .env .env.backlog
   git status --porcelain | grep -E '\.env|fly\.toml' && echo LEAK || echo clean
   grep -n "Blocks autonomy: yes" -A6 working_docs/backlog/00-spec-feedback.md | grep -c "Answer: ."
   ```

   Expected: every line `PASS` (only `tools/gitleaks` and `tools/trufflehog` may be `SKIP`), `exit=0`; both file names printed; `clean`; `1`. The run without arguments uses the default groups only: no `R3/prod-*` or `R6/*` line appears, and none is expected before task 19a.
2. The output masks secrets (at most 4 characters then `…`) and prints no workspace content, so it can be pasted into the task 02 execution notes by the agent.
3. Tell the agent (or start a new agent session on the Windows host) to resume task 02: it runs the script, records the output and the S37 step used (if any), and marks the task `done`.
4. Keep Docker Desktop running and the machine awake while agents work on tasks 20 to 22.
5. Later, when the agents reach task 19a, its agent stops `blocked` and asks you to complete [Part 19a](#part-19a-production-readiness-task-19a-not-now).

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
| `R4/whoami … not logged in` | `fly auth login` in Git Bash. |
| `R4/volume … expected exactly one volume` | `fly volumes list -a <app>`; destroy extra volumes with `fly volumes destroy <id> -a <app>` (you run it yourself; it is irreversible). |
| `R5/source-N … failed` | Run `git ls-remote <source> HEAD` yourself in Git Bash and fix credentials until it prints a hash without any prompt. |
| `R5/workspace … Git Bash path (/c/...)` | Write `C:/Users/<you>/askfolio-owner` instead (`pwd -W` prints it). |

## Part 19a. Production readiness (task 19a, not now)

**Done in task 19a, not now.** Skip this whole part during task 02. When tasks 03 to 19 are done, the agent of task 19a refreshes this part if needed, stops `blocked` and hands it to you; complete it then, right before the Fly deployment of task 20.

Why it is deferred: the production allowed origins (R6) and the production Turnstile widget (R3, production part) depend on the domain of your portfolio website, which may not exist yet. Only task 20 uses them. The local part of R3 (test keys in `.env`) stays in task 02 because local development and `askfolio eval` need it.

Do the steps in this order: R6 first, because the Turnstile widget needs the same hostnames.

### R6. Production allowed origins

**What to obtain:** the exact origins of the portfolio pages that will embed the widget in production, for example `https://janedoe.dev` and `https://www.janedoe.dev`. An origin is `https://` plus the host, plus `:port` only if it is not 443. No path, no trailing slash, no wildcard, lowercase host. The domain must be decided and yours, but the site does not need to be online yet: a domain that serves no page today is fine, as long as it is the one the portfolio will use.

**Steps:**

1. Decide the origins. If the portfolio is already online, open it in a browser and look at the address bar: the origin is everything before the first `/` after the host. If it is not online yet, write the origins it will use. If the site will answer on both the bare domain and `www`, list both.
2. In `.env.backlog`, uncomment the line and set `BACKLOG_PROD_ALLOWED_ORIGINS`, comma-separated **without spaces**: `BACKLOG_PROD_ALLOWED_ORIGINS=https://janedoe.dev,https://www.janedoe.dev`.

**Where it goes:** `.env.backlog`. Task 20 copies it into `ASKFOLIO_ALLOWED_ORIGINS` of `deploy/fly.toml` (production).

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
6. Do **not** put the production keys in `.env`. `.env` keeps `ASKFOLIO_TURNSTILE_SITE_KEY=1x00000000000000000000AA` and `ASKFOLIO_TURNSTILE_SECRET=1x0000000000000000000000000000000AA`. Task 20 sets the production secret as a Fly secret and the site key in `deploy/fly.toml`.
7. Run `node working_docs/backlog/readiness/check.mjs prod` (free: Siteverify calls cost nothing).

**Where it goes:** `.env.backlog`.

**Variables:** `BACKLOG_PROD_TURNSTILE_SITE_KEY`, `BACKLOG_PROD_TURNSTILE_SECRET`.

**Never commit:** the production secret (and, by rule, the whole `.env.backlog`).

**How it is verified** (group `prod`):

- `R3/prod-site-key`: the production site key is set and is not a Cloudflare test key.
- `R3/siteverify-prod`: Siteverify with `BACKLOG_PROD_TURNSTILE_SECRET` and the dummy token returns `success: false` **without** `invalid-input-secret` in `error-codes`, which proves the secret is a real, valid one (a production secret rejects the dummy token; a wrong secret is reported as `invalid-input-secret`).

The hostnames of the widget cannot be checked by the script: make sure they equal the hosts of R6.

### R4 re-check. Fly app and volume still present

Nothing to obtain if nothing changed since task 02. Run `node working_docs/backlog/readiness/check.mjs R4`. If a check fails, fix it with the steps of [R4](#r4-flyio-account-app-and-volume): `fly auth login` when the login expired, recreate the app or the single `askfolio_data` volume in `cdg` if they were deleted, and keep `BACKLOG_FLY_APP` and `ASKFOLIO_PUBLIC_URL` in `.env.backlog` in line with the app. Do not deploy: task 20 does it.

### `.env.backlog` lines for task 19a

After this part, the R3 production and R6 lines of `.env.backlog` are uncommented and filled:

```dotenv
# R3 production: Turnstile widget (task 19a)
BACKLOG_PROD_TURNSTILE_SITE_KEY=replace-me
BACKLOG_PROD_TURNSTILE_SECRET=replace-me

# R6: production allowed origins, https only, comma-separated, no spaces (task 19a)
BACKLOG_PROD_ALLOWED_ORIGINS=https://replace-me.example
```

### Final run and hand-back (task 19a)

1. From the repository root, in Git Bash on the Windows host:

   ```bash
   node working_docs/backlog/readiness/check.mjs tools env R3 R4 prod hygiene; echo "exit=$?"
   ```

   Expected: every line `PASS` (only `tools/gitleaks` and `tools/trufflehog` may be `SKIP`), including `R3/prod-site-key`, `R3/siteverify-prod` and `R6/allowed-origins`; `exit=0`. These groups make no paid call.
2. Tell the agent to resume task 19a: it runs the checks, records the masked output and marks the task `done`.

### Troubleshooting (task 19a)

| Symptom | Fix |
|---|---|
| `R3/siteverify-prod … invalid-input-secret` | The secret was copied wrongly: copy it again from Turnstile → widget → Settings. |
| `R3/prod-site-key … is a Cloudflare test key` | Paste the widget's real site key, not the `1x…` test key of `.env`. |
| `R6/allowed-origins … must be exactly https://host[:port]` | Remove the path or trailing slash, lowercase the host, separate origins with commas and no spaces. |
| `Unknown group(s): R6` | R6 is checked by the group `prod`: `check.mjs prod`. |
