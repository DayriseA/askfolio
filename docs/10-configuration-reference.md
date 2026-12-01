# 10 — Configuration reference

Askfolio is configured with environment variables only (`02-architecture.md` section 12). The Zod schemas live once in `packages/shared`: `serviceEnvSchema`, parsed by `parseServiceConfig` when the service starts, and `cliEnvSchema`, parsed by `parseCliConfig` for each CLI command; the variables set in the Convex deployment have their own schema, `convexEnvSchema`, parsed by `parseConvexEnv` (section 4). This document lists every `ASKFOLIO_*` variable; the "Owner" column names the document that specifies the behaviour. A document that introduces a new variable must add it here.

Conventions: durations in milliseconds unless the name says otherwise; sizes in bytes; money in USD; booleans are `true` or `false`; lists are comma-separated without spaces. "Prod" in the Required column means required when `ASKFOLIO_ENV=production`.

## 1. Both components

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_ENV` | `production` \| `development` | `production` | no | Selects validation strictness (section 7) and development conveniences (Turnstile test keys, `localhost` hostname). **Decision (this document).** | 10 |
| `ASKFOLIO_LOG_LEVEL` | `fatal`\|`error`\|`warn`\|`info`\|`debug` | `info` | no | Log verbosity. No level ever logs message text, secrets or raw IPs; the one exception is `ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES` (section 2.8), a development option refused in production. | 06 |
| `ASKFOLIO_LLM_BASE_URL` | URL | `https://openrouter.ai/api/v1` | no | OpenAI-compatible endpoint for the agent (service) and the `askfolio eval` grader (CLI). | 05 |
| `ASKFOLIO_LLM_API_KEY` | secret | — | yes | Key for that endpoint. Use a dedicated key with a daily limit. | 05, 06 |
| `ASKFOLIO_LLM_MODEL` | string | `deepseek/deepseek-v4.1-flash-1017` | no | Model id passed to the explicit provider instance. | 05 |
| `ASKFOLIO_LLM_PROVIDER_OPTIONS` | JSON object | OpenRouter host: `{"provider":{"data_collection":"deny","zdr":true,"require_parameters":true}}`; other hosts: `{}` | no | Fields merged into every request body (provider routing, privacy flags, fallback `models`). | 05 |
| `ASKFOLIO_LLM_TIMEOUT_MS` | int ≥ 1000 | `45000` | no | Timeout of one model step. | 05 |
| `ASKFOLIO_LLM_MAX_RETRIES` | int 0–5 | `2` | no | Retries on retryable provider errors (the dead-socket retry is extra). | 05 |

## 2. Service (`packages/service`)

### 2.1 HTTP, sessions, bot check

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_PORT` | int 1–65535 | `8787` | no | Listening port. | 03 |
| `ASKFOLIO_MAX_JSON_BODY_BYTES` | int ≥ 1024 | `65536` (64 KiB) | no | JSON body of `POST /v1/sessions` and `POST /v1/chat`, rejected while reading. The job-offer JSON body has its own limit (section 2.6). | 03, 06 |
| `ASKFOLIO_ALLOWED_ORIGINS` | list of origins | dev: `http://localhost:5173` | Prod | Exact origins allowed by CORS and accepted as Turnstile hostnames. Prod: each must be `https`. | 03, 06 |
| `ASKFOLIO_CLIENT_IP_HEADER` | header name or empty | `fly-client-ip` | no | Trusted header carrying the client IP; empty means the socket address. Set `cf-connecting-ip` behind Cloudflare. | 06 |
| `ASKFOLIO_SESSION_SECRET` | secret, ≥ 32 chars | dev: random per process | Prod | HMAC key for session tokens. Rotating it logs everyone out. | 06 |
| `ASKFOLIO_SESSION_TTL_SECONDS` | int 300–86400 | `7200` | no | Session lifetime. | 06 |
| `ASKFOLIO_TURNSTILE_SECRET` | secret | dev: `1x0000000000000000000000000000000AA` | Prod | Turnstile secret for siteverify. | 06 |
| `ASKFOLIO_TURNSTILE_SITE_KEY` | string | dev: `1x00000000000000000000AA` | Prod | Public site key, served to the widget in `GET /v1/health` as `turnstileSiteKey` (`02-architecture.md` section 3.2). | 03, 06, 08 |

### 2.2 Agent model and cost

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_LLM_CACHE_CONTROL` | `auto` \| `off` | `auto` | no | `auto` adds OpenRouter's top-level `cache_control` for `anthropic/*` models. | 05 |
| `ASKFOLIO_LLM_PRICE_INPUT_PER_MTOK` | decimal ≥ 0 | `1.00` | no | Uncached input price, used only when the provider reports no cost. | 05 |
| `ASKFOLIO_LLM_PRICE_CACHE_READ_PER_MTOK` | decimal ≥ 0 | `0.10` | no | Cache read price, same condition. | 05 |
| `ASKFOLIO_LLM_PRICE_CACHE_WRITE_PER_MTOK` | decimal ≥ 0 | `1.25` | no | Cache write price, same condition. | 05 |
| `ASKFOLIO_LLM_PRICE_OUTPUT_PER_MTOK` | decimal ≥ 0 | `5.00` | no | Output price, same condition. | 05 |
| `ASKFOLIO_TURN_TIMEOUT_MS` | int ≥ 10000 | `120000` | no | Total time for one turn, tool loop and validation included. | 05 |
| `ASKFOLIO_DAILY_BUDGET_USD` | decimal ≥ 0 | `2.00` | no | Spend ceiling per UTC day; `0` stops all agent work. | 05, 06 |

### 2.3 Judge

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_JUDGE_API_KEY` | secret | — | when the snapshot has a `private` project | OpenAI key for the Decisions API. Optional while the snapshot has only `public` and `summary-only` projects. Without it, a snapshot containing a `private` project is refused: at startup the service exits with an error (`02-architecture.md` section 5.3). | 05, 06 |
| `ASKFOLIO_JUDGE_BASE_URL` | URL | `https://api.openai.com/v1` | no | Decisions API base; change for regional processing. | 05 |
| `ASKFOLIO_JUDGE_MODEL` | string | `gpt-6-luna` | no | Decision model (the only one offered in the beta). | 05 |
| `ASKFOLIO_JUDGE_THRESHOLD` | decimal 0–1 | `0.4` | no | Reject when the predicate probability is at or above it. | 05 |
| `ASKFOLIO_JUDGE_MAX_REWRITES` | int 0–3 | `2` | no | Rewrites before the fixed refusal. | 05 |
| `ASKFOLIO_JUDGE_TIMEOUT_MS` | int ≥ 1000 | `10000` | no | Judge call timeout, per attempt; a timed-out attempt is not retried. On a turn under validation it ends the turn with `error` `service_unavailable` (D28), unless another call of the same round rejected the candidate, which is then rewritten; never with an unchecked answer. On the optional observation of a public answer it changes nothing of what was delivered. | 05 |
| `ASKFOLIO_JUDGE_PRICE_INPUT_PER_MTOK` | decimal ≥ 0 | `0.10` | no | For the judge cost estimate. | 05 |
| `ASKFOLIO_JUDGE_OBSERVE_PUBLIC` | boolean | `false` | no | Judge streamed public-file answers after delivery, log only. | 05 |

### 2.4 Tool loop and tools

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_MAX_TOOL_STEPS` | int 1–20 | `8` | no | Model steps per turn; the last one is forced to answer. | 05 |
| `ASKFOLIO_MAX_OUTPUT_TOKENS` | int 64–8192 | `1500` | no | Output cap per step. | 05 |
| `ASKFOLIO_MAX_TOOL_CALLS_PER_STEP` | int 1–20 | `6` | no | Calls executed per step. | 05 |
| `ASKFOLIO_TOOL_RESULT_MAX_BYTES_PER_TURN` | int ≥ 8192 | `131072` | no | Total serialised tool output per turn. | 05 |
| `ASKFOLIO_TOOL_READ_MAX_LINES` | int 20–2000 | `400` | no | Lines per `read_file` call. | 05 |
| `ASKFOLIO_TOOL_SEARCH_MAX_MATCHES` | int 1–500 | `50` | no | Matches per `search_files` call. | 05 |
| `ASKFOLIO_TOOL_SEARCH_TIMEOUT_MS` | int 100–30000 | `3000` | no | ripgrep wall-clock limit. | 05 |
| `ASKFOLIO_TOOL_LIST_MAX_ENTRIES` | int 10–2000 | `200` | no | Entries per `list_files` page. | 05 |

### 2.5 Quotas and conversations

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_MAX_MESSAGE_CHARS` | int 100–20000 | `4000` | no | Visitor message length. | 03, 06 |
| `ASKFOLIO_MAX_TURNS_PER_CONVERSATION` | int 1–200 | `40` | no | Turns before a new conversation is required. | 05, 06 |
| `ASKFOLIO_CONVERSATION_CONTEXT_CHARS` | int ≥ 2000 | `24000` | no | History replayed to the model, whole turns, newest first. | 05 |
| `ASKFOLIO_SESSION_MAX_MESSAGES` | int ≥ 1 | `120` | no | Messages per session over its whole lifetime (chat only). | 03, 06 |
| `ASKFOLIO_RATE_SESSION_PER_HOUR` | int ≥ 1 | `60` | no | Messages per session per UTC hour. | 06 |
| `ASKFOLIO_RATE_IP_PER_HOUR` | int ≥ 1 | `120` | no | Messages per IP hash per UTC hour. | 06 |
| `ASKFOLIO_RATE_IP_PER_DAY` | int ≥ 1 | `400` | no | Messages per IP hash per UTC day. | 06 |
| `ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR` | int ≥ 1 | `20` | no | Session creations per IP hash per hour. | 06 |
| `ASKFOLIO_RATE_JOB_OFFER_PER_SESSION` | int ≥ 0 | `5` | no | Job-offer analyses per session. | 06, 09 |
| `ASKFOLIO_RATE_JOB_OFFER_IP_PER_DAY` | int ≥ 0 | `20` | no | Job-offer analyses per IP hash per day. | 06, 09 |
| `ASKFOLIO_MAX_OFF_TOPIC_PER_SESSION` | int ≥ 1 | `10` | no | Off-topic answers before the session is revoked. | 06 |
| `ASKFOLIO_MAX_CONCURRENT_STREAMS` | int ≥ 1 | `8` | no | Agent turns running at once, whole service. | 05, 06 |
| `ASKFOLIO_MAX_STREAMS_PER_SESSION` | int ≥ 1 | `1` | no | Agent turns running at once per session. | 06 |

### 2.6 Job offers and PDFs

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_JOB_OFFER_MAX_CHARS` | int ≥ 1000 | `30000` | no | Pasted offer length; above it `413 payload_too_large`. | 03, 09 |
| `ASKFOLIO_JOB_OFFER_MIN_CHARS` | int ≥ 1 | `200` | no | Minimum pasted or extracted text length; below it `400 invalid_request` (pasted) or `422 document_unreadable` (PDF). | 03, 09 |
| `ASKFOLIO_JOB_OFFER_MAX_BODY_BYTES` | int ≥ 1024 | `131072` (128 KiB) | no | JSON body of a pasted job offer. | 03, 09 |
| `ASKFOLIO_JOB_OFFER_MAX_REQUIREMENTS` | int 1–15 | `15` | no | Requirements kept from the offer, most important first. | 09 |
| `ASKFOLIO_JOB_OFFER_MAX_STEPS` | int 1–20 | `12` | no | Tool steps in the evidence phase of an analysis. | 09 |
| `ASKFOLIO_JOB_OFFER_TIMEOUT_MS` | int ≥ 10000 | `150000` | no | Total time for one analysis after the stream opens. | 03, 09 |
| `ASKFOLIO_PDF_MAX_BYTES` | int ≥ 1024 | `5242880` (5 MiB) | no | Upload size, enforced while streaming. | 06, 09 |
| `ASKFOLIO_PDF_MAX_PAGES` | int 1–200 | `20` | no | Page count; above it `422 document_unreadable`. | 06, 09 |
| `ASKFOLIO_PDF_MAX_CHARS` | int ≥ 1000 | `30000` | no | Extracted text is truncated to this length. | 09 |
| `ASKFOLIO_PDF_TIMEOUT_MS` | int ≥ 1000 | `10000` | no | Worker is killed after this time. | 06, 09 |
| `ASKFOLIO_PDF_MAX_MEMORY_MB` | int 32–512 | `128` | no | Worker heap limit. | 06, 09 |
| `ASKFOLIO_PDF_CONCURRENCY` | int ≥ 1 | `1` | no | Extraction workers running at once; extra requests wait in a FIFO queue. | 09 |

Memory on the 512 MB VM (D18): the PDF worker at its kill ceiling takes about 200 MiB with these defaults (`ASKFOLIO_PDF_MAX_MEMORY_MB` + `PDF_WORKER_RSS_OVERHEAD_MB` + one 20 ms check tick), and the generic image bounds the service's V8 heap with `NODE_OPTIONS="--max-old-space-size=160 --max-semi-space-size=8"` (old space 160 MiB plus a young generation of 3 × 8 MiB, 184 MiB in all; `NODE_OPTIONS` is an image setting, not an Askfolio variable). In MiB: guest kernel and Fly reservation about 51 (measured, `06-security-and-abuse.md` section 7) + Node's file-backed pages 60 + the service outside its heap 31 + its heap ceiling 184 + the worker's own memory 166 (200 less the 34 MiB of pages it shares with the service) = about 492, within 512. Raising `ASKFOLIO_PDF_MAX_MEMORY_MB` or `ASKFOLIO_PDF_CONCURRENCY` means redoing this budget (`06-security-and-abuse.md` section 7) and possibly a larger VM.

### 2.7 State store and snapshot

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_SNAPSHOT_DIR` | path | `/snapshot` | no | Read-only directory holding the snapshot, loaded once at startup: baked into the owner image in production, bind-mounted read-only in local development. **Decision (this document).** | 02, 04, 05 |
| `ASKFOLIO_STATE_URL` | URL | dev: empty | Prod | Convex deployment URL (`https://<deployment>.convex.cloud`). Empty, allowed only in development: the service keeps its state in memory for its whole life, which is not degraded mode. Also read by `askfolio log export`. | 05, 07 |
| `ASKFOLIO_STATE_SECRET` | secret, ≥ 32 chars | — | when `ASKFOLIO_STATE_URL` is set | Shared secret sent with every state store call; must equal the Convex environment variable of the same name (section 4). Also read by `askfolio log export`. | 05, 06 |
| `ASKFOLIO_STATE_TIMEOUT_MS` | int 200–30000 | `3000` | no | Deadline of one state store call; past it the service switches to degraded mode. **Decision (this document).** | 05 |
| `ASKFOLIO_STATE_RETRY_MS` | int ≥ 1000 | `30000` | no | Interval of the background probe that brings a degraded service back to Convex. **Decision (this document).** | 05 |
| `ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION` | decimal 0–1 | `0.25` | no | Share of `ASKFOLIO_DAILY_BUDGET_USD` allowed per UTC day in degraded mode, never more than what remained of the day's budget when the state store was last seen; `0` stops agent work while degraded. **Decision (this document).** | 05, 06 |

### 2.8 Development options

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES` | boolean | `false` | no | Development only: writes each candidate the validation layer rejects on a chat turn, its text included, to the log as one `validation_candidate_rejected` line at `info` (`05-agent-runtime.md` section 5.5); `ASKFOLIO_LOG_LEVEL` at `warn` or above hides the lines. Job-offer turns log nothing. `true` with `ASKFOLIO_ENV=production` (the default) is a configuration error; in development it is a startup warning. **Decision (this document), task 58.** | 05, 06 |

## 3. CLI (`packages/cli`)

The CLI also reads the variables of section 1, the `ASKFOLIO_LLM_*` ones for `eval` only: its grader's model is `--model`, else `ASKFOLIO_LLM_MODEL` (`07-maintainer-cli.md` section 2.7). No other command calls a model; a card is written by a local agent (`04-snapshot-and-manifest.md` section 6). For `log export` only, it reads `ASKFOLIO_STATE_URL` and `ASKFOLIO_STATE_SECRET` (section 2.7).

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_PUBLIC_URL` | URL | — | no | Base URL of the deployed service. When set, `push --target fly` checks `GET /v1/health` after the deploy. | 07 |

`07-maintainer-cli.md` may add CLI-only variables (for example a workspace path); they must be registered here.

## 4. Convex deployment environment (`packages/state/convex`)

Code running inside Convex never sees the service's environment. It reads only these Convex environment variables, set with `npx convex env set <name>` on the owner's machine, through one module (`convex/lib/env.ts`) that validates them with `convexEnvSchema` of `@askfolio/shared` (a subset of the same Zod rules and defaults). **Decision (this document).**

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_STATE_SECRET` | secret, ≥ 32 chars | — | yes | Same value as the service's. Every public function rejects calls whose `secret` argument differs; without it, every call is rejected. | 05, 06 |
| `ASKFOLIO_LOG_RETENTION_DAYS` | int 1–365 | `30` | no | Question log retention, applied by the hourly retention cron. | 05, 06 |

**Decision (this document):** the variables are read on every call, so `npx convex env set` takes effect without a deployment. When either one is invalid (the secret missing or shorter than 32 characters, the retention out of range), every public function refuses the call with `state_unauthorized` and the retention run fails, so a misconfiguration shows up as degraded mode in the service's health, never as silently weaker access control or retention.

Owner-side settings that are not Askfolio variables and are never read by the service: `CONVEX_DEPLOY_KEY` (owner's machine only, read by the Convex CLI that `askfolio push --target fly` runs), and the Fly region expression of the machine-placement runbook, default `cdg,eu`, passed to `fly machine clone --region` (`07-maintainer-cli.md` section 3.10).

## 5. Notes on budget-related defaults

- `ASKFOLIO_DAILY_BUDGET_USD=2.00`: research 05 measured 0.007 to 0.022 USD per ten-turn conversation for the default model, so 2 USD covers roughly 100 to 250 conversations a day, an order of magnitude above expected traffic (about 300 a month), while capping a worst month at about 60 USD. Set the OpenRouter key's daily limit to about 3 USD as the backstop (`06-security-and-abuse.md` section 4.1).
- The `ASKFOLIO_LLM_PRICE_*` defaults are deliberately pessimistic (several times the default model's prices). They only apply when the provider reports no cost; OpenRouter reports it. With another endpoint, set real prices or accept that the budget trips early.
- Quotas are generous for humans (D7): no recruiter sends 60 messages an hour; a script is stopped by per-IP limits and, at worst, by the budget.
- The judge costs about 0.0003 USD per check (0.10 USD per million input tokens, no output charge); at most three checks per private-tier turn.
- `ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION=0.25`: while the state store is unreachable, a day costs at most 0.50 USD with the default budget, plus the turns in flight; the key limit stays the hard backstop.

## 6. Examples

`.env.example` (development, used by `deploy/docker-compose.yml`):

```dotenv
ASKFOLIO_ENV=development
ASKFOLIO_PORT=8787
ASKFOLIO_ALLOWED_ORIGINS=http://localhost:5173
ASKFOLIO_LLM_BASE_URL=https://openrouter.ai/api/v1
ASKFOLIO_LLM_API_KEY=sk-or-v1-replace-me
ASKFOLIO_LLM_MODEL=deepseek/deepseek-v4.1-flash-1017
ASKFOLIO_JUDGE_API_KEY=
ASKFOLIO_TURNSTILE_SITE_KEY=1x00000000000000000000AA
ASKFOLIO_TURNSTILE_SECRET=1x0000000000000000000000000000000AA
ASKFOLIO_SESSION_SECRET=
ASKFOLIO_STATE_URL=
ASKFOLIO_STATE_SECRET=
ASKFOLIO_DAILY_BUDGET_USD=0.50
ASKFOLIO_LOG_LEVEL=debug
# ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES=true
```

With `ASKFOLIO_STATE_URL` empty, the development service keeps its state in memory. `ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES` stays commented out except while tuning the rubric (`12-operator-guide.md` section 7); it never goes in `fly.toml` or `fly secrets`, where the service would refuse to start. To develop against Convex, deploy `packages/state` to a development deployment (`npx convex dev --once` with its development deploy key) and set both state variables to it; only `askfolio push --target fly` deploys to production.

`deploy/docker-compose.yml` (excerpt):

```yaml
services:
  askfolio:
    build: { context: .., dockerfile: deploy/Dockerfile }
    env_file: ../.env
    ports: ["8787:8787"]
    volumes: ["../snapshot:/snapshot:ro"]
    user: "1000:1000"
    read_only: true
    tmpfs: ["/tmp:size=64m,noexec,nosuid"]
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    mem_limit: 512m
    pids_limit: 128
  demo:
    image: nginx:1.27-alpine
    volumes: ["../examples/portfolio-demo:/usr/share/nginx/html:ro"]
    ports: ["5173:80"]
```

`../snapshot` is the directory written by `askfolio push --target local:<askfolio checkout>/snapshot`; restart the `askfolio` service after each push.

Fly production. Secrets go through `fly secrets`; non-secret values go in the `[env]` section of `fly.toml`, which has no `[[mounts]]` section (D18):

```sh
fly secrets set \
  ASKFOLIO_LLM_API_KEY=sk-or-v1-... \
  ASKFOLIO_JUDGE_API_KEY=sk-proj-... \
  ASKFOLIO_TURNSTILE_SECRET=0x4AAAAAAA... \
  ASKFOLIO_SESSION_SECRET="$(openssl rand -base64 48)" \
  ASKFOLIO_STATE_SECRET=<same value as in Convex>
```

```toml
[env]
  ASKFOLIO_ENV = "production"
  ASKFOLIO_PORT = "8787"
  ASKFOLIO_STATE_URL = "https://example-deployment-123.convex.cloud"
  ASKFOLIO_ALLOWED_ORIGINS = "https://example.dev,https://www.example.dev"
  ASKFOLIO_TURNSTILE_SITE_KEY = "0x4AAAAAAA..."
  ASKFOLIO_DAILY_BUDGET_USD = "2.00"
  ASKFOLIO_LLM_PROVIDER_OPTIONS = '{"provider":{"order":["deepinfra","fireworks","parasail"],"allow_fallbacks":true,"data_collection":"deny","zdr":true,"require_parameters":true}}'
```

## 7. Validation rules (Zod, in prose)

- The schema parses `process.env` once at startup. Any failure prints one line per invalid variable (name and rule, never the value) and exits with code 1. The service never starts with an invalid configuration.
- Numbers use coercion from strings, must be finite, and respect the integer and range constraints in the tables. Booleans accept only `true` or `false`. Enums are case-sensitive.
- URLs must parse with `new URL()`; in production `ASKFOLIO_LLM_BASE_URL`, `ASKFOLIO_JUDGE_BASE_URL` and `ASKFOLIO_STATE_URL` must be `https`. Origins in `ASKFOLIO_ALLOWED_ORIGINS` are normalised to `scheme://host[:port]`; a path, query, wildcard or trailing slash is an error.
- `ASKFOLIO_LLM_PROVIDER_OPTIONS` must parse as JSON and be an object (not an array or scalar), at most 4 KiB.
- **Required in production**: `ASKFOLIO_LLM_API_KEY`, `ASKFOLIO_SESSION_SECRET` (at least 32 characters), `ASKFOLIO_TURNSTILE_SECRET`, `ASKFOLIO_TURNSTILE_SITE_KEY`, `ASKFOLIO_ALLOWED_ORIGINS` (non-empty), `ASKFOLIO_STATE_URL`. Turnstile test keys are rejected in production, and so is `ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES=true` (task 58): a production log leaves the machine, and a rejected candidate may hold private code.
- **State store, every environment**: when `ASKFOLIO_STATE_URL` is set, `ASKFOLIO_STATE_SECRET` is required and at least 32 characters. Whether Convex answers is not a configuration check: an unreachable store at startup means degraded mode, not a refusal to start.
- **Judge key, every environment**: `ASKFOLIO_JUDGE_API_KEY` is not checked by the Zod schema alone but against the snapshot: it is mandatory as soon as the snapshot to load contains a `private` project. Startup with such a snapshot and no key is fatal (exit code 1) (`02-architecture.md` section 5.3).
- **Development** (`ASKFOLIO_ENV=development`): an empty `ASKFOLIO_STATE_URL` selects the in-memory state store (warning logged); Turnstile variables default to Cloudflare's always-pass test keys; an empty `ASKFOLIO_SESSION_SECRET` is replaced by a random value per process (warning logged); `ASKFOLIO_ALLOWED_ORIGINS` defaults to the demo page origins; `ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES=true` is allowed, with a warning that the log may then hold private code. `ASKFOLIO_LLM_API_KEY` stays required for the service; automated tests do not load the environment and use the mock model.
- Secret fields (`*_API_KEY`, `*_SECRET`) are typed as redacted strings: their `toString` and JSON serialisation yield `[redacted]`.
- Unknown variables starting with `ASKFOLIO_` produce a startup warning, to catch typos. Decision (this document), task 35: a name that another component reads (the service's `ASKFOLIO_TURNSTILE_SECRET` in the CLI, for example) is a warning in the service and a debug line in the CLI, shown with `--verbose` or `ASKFOLIO_LOG_LEVEL=debug`: the local stack's `.env` is also the file an operator loads for `askfolio eval` (`12-operator-guide.md` section 7), so the service's names are expected there; a name no component reads stays a warning in both.
- The parsed configuration is frozen and passed explicitly; no module reads `process.env` directly.
