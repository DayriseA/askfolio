# Operating a Fly.io and Convex deployment from a checkout

This file is for an owner who deploys Askfolio to Fly.io and Convex from a checkout of this repository. The path for running an instance is [`docs/12-operator-guide.md`](../docs/12-operator-guide.md); this file complements it: where the identifiers of the deployment live on the owner's machine, how a command uses them, and an optional check of the setup. It holds no value, and no value is ever written in a tracked file.

## Where things live

- **`<checkout>/.env`** (git-ignored): the configuration of the local stack, of the CLI and of `askfolio eval`, with the provider keys. Template: [`deploy/.env.example`](.env.example).
- **`<checkout>/.env.owner`** (git-ignored): the identifiers and secrets of the deployment, listed below. No product code reads it and nothing loads it by default. Template: [`deploy/.env.owner.example`](.env.owner.example).
- **The owner workspace** (outside the repository, path in `OWNER_WORKSPACE`): `askfolio.yaml`, the profile, the deployment's `fly.toml` and `.askfolio/` (`docs/12-operator-guide.md` section 2.1).
- **The `fly` login of the machine**: `fly auth whoami` says who is logged in. Machine ids and the app's state are read from Fly when needed (`fly status -a "$OWNER_FLY_APP"`), never noted in the repository.

## Variables of `.env.owner`

| Variable | What it is |
|---|---|
| `OWNER_FLY_APP` | Name of the Fly app that runs production; the same as `app` in `<workspace>/fly.toml` |
| `OWNER_FLY_REGION`, `OWNER_FLY_REGION_EXPRESSION` | Primary region of the app (`primary_region` of `fly.toml`), and the region expression of `fly machine clone`, which starts with it (`docs/07-maintainer-cli.md` section 3.10) |
| `ASKFOLIO_PUBLIC_URL` | Public address of the production service. It keeps the name the CLI reads for the health check of `askfolio push --target fly` |
| `OWNER_WORKSPACE` | Absolute path of the owner workspace |
| `OWNER_CONVEX_PROD_URL` | URL of the production Convex deployment |
| `OWNER_CONVEX_PROD_DEPLOY_KEY` | Deploy key of the production deployment |
| `OWNER_PROD_STATE_SECRET` | `ASKFOLIO_STATE_SECRET` of the production deployment |
| `OWNER_CONVEX_DEV_URL`, `OWNER_CONVEX_DEV_DEPLOY_KEY`, `OWNER_DEV_STATE_SECRET` | The same three for a development deployment, optional: all three or none |
| `OWNER_PROD_TURNSTILE_SITE_KEY`, `OWNER_PROD_TURNSTILE_SECRET` | The production Turnstile widget |
| `OWNER_PROD_ALLOWED_ORIGINS` | The origins production accepts |

The Turnstile and origin values are a copy of what production is configured with (`<workspace>/fly.toml` and `fly secrets`); production is the reference when they differ.

## Rules

- **Read the file only in the shell of the command that needs it, without exporting it:** `. ./.env.owner`, never `set -a`, which would hand every key of the file to every child process. Pass a command only the values it needs, on its own line (`NAME="$OWNER_…" <command>`). Never copy its values into `.env`, into a tracked file, into a commit message or into a conversation, and never print them (`docs/12-operator-guide.md` section 2.2).
- **A deploy key is set for one command only,** as `CONVEX_DEPLOY_KEY="$OWNER_CONVEX_…_DEPLOY_KEY" <command>`. `CONVEX_DEPLOY_KEY` and `CONVEX_DEPLOYMENT` are never exported and never written in `.env` or `.env.owner`.
- **Production needs the owner's explicit approval, each time** (`docs/12-operator-guide.md` section 8). Functions reach the production deployment only through `askfolio push --target fly`.
- **Automated tests never call a deployment** (`AGENTS.md`).

## Production

Follow `docs/12-operator-guide.md` section 8, with `<app>` = `$OWNER_FLY_APP` and `<workspace>` = `$OWNER_WORKSPACE`. The commands run on the host: the development container has no docker and no flyctl, and holds no owner credential of its own (it mounts the checkout, so `.env.owner` is readable there; only the development deployment's command below reads it inside the container). Here `askfolio` is the CLI built in the checkout, `node packages/cli/dist/bin.js`, after `pnpm install --frozen-lockfile && pnpm build` on the host.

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

A development deployment is optional. When there is one, it is the deployment for any live check against Convex that is not a production push: it has its own data, its own deploy key and its own state secret, and the operator guide does not cover it.

- Send it the functions of `packages/state/convex/`, in the development container:

  ```sh
  node scripts/container.mjs -c '. ./.env.owner
  CONVEX_DEPLOY_KEY="$OWNER_CONVEX_DEV_DEPLOY_KEY" pnpm --filter @askfolio/state exec convex dev --once'
  ```

- Point a local service or a CLI command at it by setting, for that command, `ASKFOLIO_STATE_URL="$OWNER_CONVEX_DEV_URL"` and `ASKFOLIO_STATE_SECRET="$OWNER_DEV_STATE_SECRET"`.

## The readiness check

`node scripts/readiness-check.mjs [group ...]` is an optional check of this reference setup: Fly.io, Convex, and the workspace layout of `docs/12-operator-guide.md`. It is not a validator of every configuration the CLI accepts: it reads `askfolio.yaml` with a minimal reader of its `source:` and `tier:` keys, and expects the profile at `profile/PROFILE.md`.

It runs on the host (it needs docker, flyctl and the owner workspace), reads `.env` and `.env.owner` at the repository root, prints one `PASS`, `FAIL` or `SKIP` line per check, and exits 1 when a check fails. It never creates, changes or deploys anything. It prints no secret (at most four characters of one) and nothing that identifies the deployment: a label stands for the Fly app, the public URL, the Convex URLs and deployment names, the origins, the workspace and its sources. Its first line names the absolute path of the checkout, which may hold a user name: mask it before pasting the output into a note or a conversation.

With no argument it runs the default groups, which make no paid call:

| Group | What it checks |
|---|---|
| `tools` | Node 26, pnpm at the version of `packageManager`, git 2.30 or later, Docker with compose v2, ripgrep, flyctl; optional gitleaks and trufflehog |
| `env` | `.env` and `.env.owner` exist and can be sourced by bash (LF, no BOM, values with spaces or shell characters in single quotes); no `CONVEX_*` variable in them, no `OWNER_*` variable in `.env`, and every `ASKFOLIO_*` name documented in `docs/10-configuration-reference.md` |
| `workspace` | The workspace, outside the repository, with `askfolio.yaml`, `profile/PROFILE.md`, valid tiers and reachable sources; sample job offers in `job-offers/` checked when present (a `SKIP` when absent) |
| `fly` | `fly` logged in, the app, no volume (D15), its machines, `OWNER_FLY_REGION` a region code and the region expression starting with it, `ASKFOLIO_PUBLIC_URL` an https origin. Read-only `fly` commands |
| `convex` | For the production deployment, and the development one when configured: the URL, the deploy key and its type, the deployment's `ASKFOLIO_STATE_SECRET`. A development deployment is a `SKIP` when none of its variables is set and a `FAIL` when partly set; it must differ from production. `ASKFOLIO_STATE_URL` of `.env` is empty or the development deployment, never production. Read-only calls to the Convex deployment API |
| `turnstile` | `.env` holds Cloudflare's documented test keys, which local development and `askfolio eval` use, and Siteverify accepts the test secret |
| `hygiene` | `.env`, `.env.owner`, `snapshot/` and `packages/state/.env.local` are ignored by git, and none of them, nor `deploy/fly.toml`, is tracked |

The other groups run only when named, for example `node scripts/readiness-check.mjs fly convex prod`:

| Group | When it applies | What it checks |
|---|---|---|
| `openai-compatible` | A deployment that lists the OpenAI-compatible endpoint (the default) | One call of a few tokens with the key of `.env`; costs a fraction of a cent |
| `anthropic` | A deployment that lists `anthropic` in `ASKFOLIO_LLM_PROVIDERS` (D3) | One call of a few tokens with the Console API key of `.env`, never a subscription token (`sk-ant-oat…`); costs a fraction of a cent |
| `judge` | A snapshot with a `private` project | One Decisions API call with the judge key of `.env`; costs a fraction of a cent |
| `eval` | Before an `askfolio eval` run | `.env` in development, at least 200 sessions per IP per hour, a daily budget the service accepts and that exceeds one turn's reservation (0.05 USD), and the visitor ceiling at its value (`docs/07-maintainer-cli.md` section 3.9); the Turnstile test keys are the `turnstile` group's |
| `prod` | Before a production deployment | The production Turnstile keys (not test keys, the secret accepted by Cloudflare) and the allowed origins (https, exact, comma-separated) |

When the Convex deployment API changes its answer, fix the script; never weaken a check.
