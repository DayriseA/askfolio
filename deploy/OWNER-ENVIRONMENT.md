# The maintainer's own Fly and Convex resources

This file is the maintainer's tooling. Self-hosting Askfolio needs none of it: the path for an owner is [`docs/12-operator-guide.md`](../docs/12-operator-guide.md).

It says where the identifiers of the maintainer's own deployment live on their machine, how a command uses them and how to check that they work. It holds no value, and no value is ever written in a tracked file.

## Where things live

- **`<checkout>/.env`** (git-ignored): the configuration of the local stack, of the CLI and of `askfolio eval`, with the provider keys. Template: `deploy/.env.example`.
- **`<checkout>/.env.owner`** (git-ignored): the identifiers and secrets of the maintainer's own infrastructure, listed below. No product code reads it and nothing loads it by default. Template: at the end of this file.
- **The owner workspace** (outside the repository, path in `OWNER_WORKSPACE`): `askfolio.yaml`, the profile, the deployment's `fly.toml` and `.askfolio/` (`docs/12-operator-guide.md` section 2.1).
- **The `fly` login of the machine**: `fly auth whoami` says who is logged in. Machine ids and the app's state are read from Fly when needed (`fly status -a "$OWNER_FLY_APP"`), never noted in the repository.

## External resources and their check

`node scripts/readiness-check.mjs` verifies that each resource is present and works. It runs on the host (it needs docker, flyctl and the owner workspace), prints one `PASS`, `FAIL` or `SKIP` line per check, and exits 1 when a check fails. It prints no secret (at most four characters of one) and nothing that identifies the deployment: a label stands for the Fly app, the public URL, the Convex URLs and deployment names, the origins, the workspace and its sources.

| Id | Resource | Lives in | Check group |
|---|---|---|---|
| R1 | Key of the OpenAI-compatible endpoint (OpenRouter by default), with a daily credit limit (`docs/06-security-and-abuse.md` section 4.1): `ASKFOLIO_LLM_*` | `.env` | `R1` (paid) |
| R2 | OpenAI project key with Decisions API access for the judge: `ASKFOLIO_JUDGE_API_KEY` | `.env` | `R2` (paid) |
| R3, local | Cloudflare's documented Turnstile test keys, required by local development and `askfolio eval` | `.env` | `R3` |
| R3, production | Site key and secret of the production Turnstile widget | `.env.owner` | `prod` |
| R4 | Fly.io account, `fly` logged in, the app, **no volume** (D18), primary region `cdg`, region expression `cdg,eu` (`docs/07-maintainer-cli.md` section 3.10) | the `fly` login, `.env.owner` | `R4` |
| R5 | Owner workspace outside the repository: `askfolio.yaml`, `profile/PROFILE.md`, its projects with git access to every source, `job-offers/offer.txt` and `job-offers/offer.pdf` | the workspace, path in `.env.owner` | `R5` |
| R6 | Production allowed origins: `https`, exact, comma-separated, no spaces | `.env.owner` | `prod` |
| R7 | Tools on the host: Node 26, pnpm at the version of `packageManager`, git 2.30 or later, Docker with compose v2, ripgrep, flyctl; optional gitleaks and trufflehog | the machine | `tools` |
| R8 | Convex project in `aws-eu-west-1` (D19) with a production and a development deployment; for each, its URL, a deploy key, and a state secret also set in the deployment as `ASKFOLIO_STATE_SECRET` | Convex dashboard, `.env.owner` | `R8` |
| R9 | Anthropic Console API key (D34), for a deployment that lists `anthropic` in `ASKFOLIO_LLM_PROVIDERS`; never a subscription OAuth token (`sk-ant-oat…`): `ASKFOLIO_ANTHROPIC_API_KEY` | `.env` | `R9` (paid) |

- **Without argument** the script runs the default groups: `tools`, `env`, `R1`, `R2`, `R3`, `R4`, `R5`, `R8`, `hygiene`. `prod` and `R9` run only when named, and a run may name any groups: `node scripts/readiness-check.mjs tools env R4 R8 hygiene`.
- **Cost:** only `R1`, `R2` and `R9` make a paid call, each a fraction of a cent. `R4` runs read-only `fly` commands and `R8` read-only calls to the Convex deployment API; nothing is created, changed or deployed.
- **`env`** checks that `.env` and `.env.owner` exist and can be sourced by bash (LF, no BOM, values with spaces or shell characters in single quotes), that no `CONVEX_*` variable is set in them, that no `OWNER_*` variable is in `.env`, and that every `ASKFOLIO_*` name is documented in `docs/10-configuration-reference.md`. It also requires in `.env` the values the evaluation runs with (S04): `ASKFOLIO_ENV=development`, `ASKFOLIO_DAILY_BUDGET_USD=2.00`, `ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR` of at least 200, and `ASKFOLIO_VISITOR_DAILY_BUDGET_USD` at the daily budget's value (`docs/07-maintainer-cli.md` section 3.9).
- **`R8`** also requires `ASKFOLIO_STATE_URL` of `.env` to be empty (state in memory) or the development deployment with its secret, never the production deployment.
- **`hygiene`** checks that `.env`, `.env.owner`, `snapshot/` and `packages/state/.env.local` are ignored by git and that none of them, nor `deploy/fly.toml`, is tracked.
- **Its output can be pasted** into a note or a conversation: see above what it never prints.

When the Convex deployment API changes its answer, fix the script; never weaken a check.

## Variables of `.env.owner`

| Variable | What it is |
|---|---|
| `OWNER_FLY_APP` | Name of the Fly app that runs production; the same as `app` in `<workspace>/fly.toml` |
| `OWNER_FLY_REGION`, `OWNER_FLY_REGION_EXPRESSION` | Primary region of the app, and the region expression of its machines |
| `ASKFOLIO_PUBLIC_URL` | Public address of the production service. It keeps the name the CLI reads for the health check of `askfolio push --target fly` |
| `OWNER_WORKSPACE` | Absolute path of the owner workspace |
| `OWNER_CONVEX_PROD_URL` | URL of the production Convex deployment |
| `OWNER_CONVEX_PROD_DEPLOY_KEY` | Deploy key of the production deployment |
| `OWNER_PROD_STATE_SECRET` | `ASKFOLIO_STATE_SECRET` of the production deployment |
| `OWNER_CONVEX_DEV_URL` | URL of the development Convex deployment |
| `OWNER_CONVEX_DEV_DEPLOY_KEY` | Deploy key of the development deployment |
| `OWNER_DEV_STATE_SECRET` | `ASKFOLIO_STATE_SECRET` of the development deployment |
| `OWNER_PROD_TURNSTILE_SITE_KEY`, `OWNER_PROD_TURNSTILE_SECRET` | The production Turnstile widget |
| `OWNER_PROD_ALLOWED_ORIGINS` | The origins production accepts |

The Turnstile and origin values are a copy of what production is configured with (`<workspace>/fly.toml` and `fly secrets`); production is the reference when they differ.

## Rules

- **Read the file only in the shell of the command that needs it, without exporting it:** `. ./.env.owner`, never `set -a`, which would hand every key of the file to every child process. Pass a command only the values it needs, on its own line (`NAME="$OWNER_…" <command>`). Never copy its values into `.env`, into a tracked file, into a commit message or into the conversation, and never print them (`docs/12-operator-guide.md` section 2.2).
- **A deploy key is set for one command only,** as `CONVEX_DEPLOY_KEY="$OWNER_CONVEX_…_DEPLOY_KEY" <command>`. `CONVEX_DEPLOY_KEY` and `CONVEX_DEPLOYMENT` are never exported and never written in `.env` or `.env.owner`.
- **Production needs the maintainer's explicit approval, each time** (`docs/12-operator-guide.md` section 8). Functions reach the production deployment only through `askfolio push --target fly`.
- **Automated tests never call a deployment** (`AGENTS.md`).

## Production

Follow `docs/12-operator-guide.md` section 8, with `<app>` = `$OWNER_FLY_APP` and `<workspace>` = `$OWNER_WORKSPACE`. The commands run on the host: the development container has no docker, no flyctl and no owner credentials. `askfolio` is not installed on the machine's `PATH`: it is the CLI built in this checkout, `node packages/cli/dist/bin.js`, after `pnpm install --frozen-lockfile && pnpm build` on the host.

```sh
. ./.env.owner   # shell variables only: nothing is exported
node packages/cli/dist/bin.js push --workspace "$OWNER_WORKSPACE" --target "fly:$OWNER_FLY_APP" --dry-run
# after the approval:
ASKFOLIO_PUBLIC_URL="$ASKFOLIO_PUBLIC_URL" CONVEX_DEPLOY_KEY="$OWNER_CONVEX_PROD_DEPLOY_KEY" \
  node packages/cli/dist/bin.js push --workspace "$OWNER_WORKSPACE" --target "fly:$OWNER_FLY_APP"
curl -s "$ASKFOLIO_PUBLIC_URL/v1/health"
```

The question log of production (`docs/12-operator-guide.md` section 13) is read with `ASKFOLIO_STATE_URL="$OWNER_CONVEX_PROD_URL" ASKFOLIO_STATE_SECRET="$OWNER_PROD_STATE_SECRET" node packages/cli/dist/bin.js log export --format csv`.

## The development deployment

The development deployment is the one to use for any live check against Convex that is not a production push (the maintainer may call it pre-production). It has its own data, its own deploy key and its own state secret, and the operator guide does not cover it.

- Send it the functions of `packages/state/convex/`, in the development container:

  ```sh
  node scripts/container.mjs -c '. ./.env.owner
  CONVEX_DEPLOY_KEY="$OWNER_CONVEX_DEV_DEPLOY_KEY" pnpm --filter @askfolio/state exec convex dev --once'
  ```

- Point a local service or a CLI command at it by setting, for that command, `ASKFOLIO_STATE_URL="$OWNER_CONVEX_DEV_URL"` and `ASKFOLIO_STATE_SECRET="$OWNER_DEV_STATE_SECRET"`.

## Template of `.env.owner`

Placeholders only: every `replace-me` is replaced, and the script reports any that is left. One `KEY=VALUE` per line, LF line endings; the deploy keys contain `|`, so they keep their single quotes.

```dotenv
# The owner's own infrastructure. Never read by product code, never loaded by default. Never commit.
# Cloudflare Turnstile, production widget.
OWNER_PROD_TURNSTILE_SITE_KEY=replace-me
OWNER_PROD_TURNSTILE_SECRET=replace-me

# Fly.io (no volume, D18)
OWNER_FLY_APP=replace-me
OWNER_FLY_REGION=cdg
OWNER_FLY_REGION_EXPRESSION=cdg,eu
ASKFOLIO_PUBLIC_URL=https://replace-me.fly.dev

# Owner workspace, absolute path outside the repository (on Windows: C:/Users/<you>/askfolio-owner)
OWNER_WORKSPACE=replace-me

# Convex, project in aws-eu-west-1.
# Never add CONVEX_DEPLOY_KEY or CONVEX_DEPLOYMENT to this file or to .env.
OWNER_CONVEX_PROD_URL=https://replace-me.convex.cloud
OWNER_CONVEX_PROD_DEPLOY_KEY='replace-me'
OWNER_PROD_STATE_SECRET=replace-me
OWNER_CONVEX_DEV_URL=https://replace-me.convex.cloud
OWNER_CONVEX_DEV_DEPLOY_KEY='replace-me'
OWNER_DEV_STATE_SECRET=replace-me

# Production allowed origins, https only, comma-separated, no spaces.
OWNER_PROD_ALLOWED_ORIGINS=https://replace-me.example
```
