# 10 — Configuration reference

Askfolio is configured with environment variables only (`02-architecture.md` section 12). The Zod schemas live once in `packages/shared`: `serviceEnvSchema`, parsed by `parseServiceConfig` when the service starts, and `cliEnvSchema`, parsed by `parseCliConfig` for each CLI command; the variables set in the Convex deployment have their own schema, `convexEnvSchema`, parsed by `parseConvexEnv` (section 4). This document lists every `ASKFOLIO_*` variable; the "Owner" column names the document that specifies the behaviour. A document that introduces a new variable must add it here.

Conventions: durations in milliseconds unless the name says otherwise; sizes in bytes; money in USD; booleans are `true` or `false`; lists are comma-separated without spaces. "Prod" in the Required column means required when `ASKFOLIO_ENV=production`.

## 1. Both components

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_LOG_LEVEL` | `fatal`\|`error`\|`warn`\|`info`\|`debug` | `info` | no | Log verbosity. No level ever logs message text, secrets or raw IPs; the one exception is `ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES` (section 2.8), a development option refused in production. | 06 |
| `ASKFOLIO_LLM_BASE_URL` | URL | `https://openrouter.ai/api/v1` | no | Endpoint of the OpenAI-compatible provider of the agent (service, when `ASKFOLIO_LLM_PROVIDERS` lists `openai-compatible`, D3), and for the fallback grader of `askfolio eval` (CLI, `--grader api` only, D10). | 05 |
| `ASKFOLIO_LLM_API_KEY` | secret | — | service: when `ASKFOLIO_LLM_PROVIDERS` lists `openai-compatible` (the default); CLI: `--grader api` only | Key for that endpoint. Use a dedicated key with a daily limit. | 05, 06 |
| `ASKFOLIO_LLM_MODEL` | string | `deepseek/deepseek-v4.1-flash-1017` | no | Model id passed to the explicit provider instance. `deepseek/deepseek-v4.1-flash-1214` is verified too (D3). | 05 |
| `ASKFOLIO_LLM_PROVIDER_OPTIONS` | JSON object | OpenRouter host: `{"provider":{"data_collection":"deny","zdr":true,"require_parameters":true}}`; other hosts: `{}` | no | Fields merged into every request body (provider routing, privacy flags, fallback `models`). | 05 |

## 2. Service (`packages/service`)

### 2.1 HTTP, sessions, bot check

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_ENV` | `production` \| `development` | `production` | no | Selects validation strictness (section 7) and development conveniences (Turnstile test keys, `localhost` hostname). | 10 |
| `ASKFOLIO_PORT` | int 1–65535 | `8787` | no | Listening port. | 03 |
| `ASKFOLIO_MAX_JSON_BODY_BYTES` | int ≥ 1024 | `65536` (64 KiB) | no | JSON body of `POST /v1/sessions` and `POST /v1/chat`, rejected while reading. The job-offer JSON body has its own limit (section 2.6). | 03, 06 |
| `ASKFOLIO_ALLOWED_ORIGINS` | list of origins | dev: `http://localhost:5173` | Prod | Exact origins allowed by CORS and accepted as Turnstile hostnames. Prod: each must be `https`. | 03, 06 |
| `ASKFOLIO_CLIENT_IP_HEADER` | header name or empty | `fly-client-ip` | no | Trusted header carrying the client IP; empty means the socket address. Set `cf-connecting-ip` behind Cloudflare. | 06 |
| `ASKFOLIO_SESSION_SECRET` | secret, ≥ 32 chars | dev: random per process | Prod | HMAC key for session tokens. Rotating it logs everyone out. | 06 |
| `ASKFOLIO_SESSION_TTL_SECONDS` | int 300–86400 | `7200` | no | Session lifetime. | 06 |
| `ASKFOLIO_TURNSTILE_SECRET` | secret | dev: `1x0000000000000000000000000000000AA` | Prod | Turnstile secret for siteverify. | 06 |
| `ASKFOLIO_TURNSTILE_SITE_KEY` | string | dev: `1x00000000000000000000AA` | Prod | Public site key, served to the widget in `GET /v1/health` as `turnstileSiteKey` (`02-architecture.md` section 3.2). | 03, 06, 08 |

### 2.2 Agent model and cost

The agent has one or two providers, in the order of `ASKFOLIO_LLM_PROVIDERS` (D3): the `ASKFOLIO_LLM_*` variables configure the OpenAI-compatible provider, the `ASKFOLIO_ANTHROPIC_*` ones the Anthropic provider. Every model call goes to the first provider of the order that can serve it and to the next one when the first fails before its first content part (`05-agent-runtime.md` section 2.6).

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_LLM_PROVIDERS` | list of `openai-compatible`, `anthropic` | `openai-compatible` | no | The providers of the agent, in order: one or two, each at most once. The first is the main provider, the second the fallback (D3). | 05 |
| `ASKFOLIO_ANTHROPIC_API_KEY` | secret | — | when `ASKFOLIO_LLM_PROVIDERS` lists `anthropic` | Console API key of the Anthropic provider, never a subscription token. Use a key of a workspace dedicated to the service, with auto-reload off (`12-operator-guide.md`). | 05, 06 |
| `ASKFOLIO_ANTHROPIC_MODEL` | string | `claude-sonnet-5-6` | no | Model id passed to the explicit Anthropic instance. | 05 |
| `ASKFOLIO_ANTHROPIC_EFFORT` | `low` \| `medium` \| `high` \| `xhigh` \| `max` | `medium` | no | Effort of every Anthropic call, sent as `output_config.effort`. `medium` is also what the API applies when no effort is sent. A higher effort costs more output tokens and a longer silence before the first text of a step (`05-agent-runtime.md` section 2.4). Thinking is adaptive with its display omitted, always (`05-agent-runtime.md` section 2.5). | 05 |
| `ASKFOLIO_ANTHROPIC_BASE_URL` | URL | `https://api.anthropic.com/v1` | no | Endpoint of the Anthropic Messages API. | 05 |
| `ASKFOLIO_ANTHROPIC_PRICE_INPUT_PER_MTOK` | decimal ≥ 0 | `2.00` (Claude Sonnet 5.6's list price) | no | Uncached input price of the Anthropic provider, which reports no cost: every Anthropic call is priced with these four. With a model other than the default and the price unset, `ASKFOLIO_LLM_PRICE_INPUT_PER_MTOK`'s default (1.00) applies, with the warning `default_llm_prices`. A call whose prompt exceeds 100 000 tokens is priced at these prices times `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR` (`05-agent-runtime.md` section 9.1). | 05 |
| `ASKFOLIO_ANTHROPIC_PRICE_CACHE_READ_PER_MTOK` | decimal ≥ 0 | `0.10` (same) | no | Cache read price, same rules (pessimistic default 0.10). | 05 |
| `ASKFOLIO_ANTHROPIC_PRICE_CACHE_WRITE_PER_MTOK` | decimal ≥ 0 | `2.50` (same, 5-minute lifetime) | no | Cache write price, same rules (pessimistic default 1.25). | 05 |
| `ASKFOLIO_ANTHROPIC_PRICE_OUTPUT_PER_MTOK` | decimal ≥ 0 | `10.00` (same) | no | Output price, thinking included, same rules (pessimistic default 5.00). | 05 |
| `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR` | decimal ≥ 1 | `1` | no | What an Anthropic call whose prompt, cache reads and writes included, exceeds 100 000 tokens costs, as a multiple of the four prices above, the whole call (D3, `05-agent-runtime.md` section 9.1). `1` says the model has no such tier, as for Claude Sonnet 5.6, the default model. It is taken as it is whatever the model, with no warning: the operator of a model whose price list has a tier sets it (`5` for Claude Haiku 5.5), or calls above the threshold are under-counted. The threshold is fixed. | 05 |
| `ASKFOLIO_ANTHROPIC_BUDGET_WEIGHT` | decimal 0–1 | `1` | no | What an Anthropic call counts against the daily budget and the visitor's ceiling: its cost times this weight (D3). The cost recorded for the call (ledger, question log, logs) stays its real cost, and `ASKFOLIO_MAX_TURN_COST_USD` compares real cost. With `0.15`, a visitor's ceiling of 1.50 USD lets them spend 10 USD of credits. The OpenAI-compatible provider always counts at its cost. | 05, 06 |
| `ASKFOLIO_LLM_CACHE_CONTROL` | `auto` \| `off` | `auto` | no | `auto` adds OpenRouter's top-level `cache_control` for `anthropic/*` models (OpenAI-compatible provider only; the Anthropic provider always caches, `05-agent-runtime.md` section 2.5). | 05 |
| `ASKFOLIO_LLM_REASONING_EFFORT` | `none` \| `minimal` \| `low` \| `medium` \| `high` \| `xhigh` | unset | no | Reasoning effort of every agent model call (tool loop, rewrite, job-offer phases), sent as the request field `reasoning_effort` to the OpenAI-compatible provider only (the Anthropic provider has `ASKFOLIO_ANTHROPIC_EFFORT`); unset sends nothing and the provider's default applies. A `reasoning_effort`, `reasoningEffort` or `reasoning` field of `ASKFOLIO_LLM_PROVIDER_OPTIONS` wins over it. Any other value fails at startup. The accepted values are the levels both OpenAI's `reasoning_effort` and OpenRouter's (its shorthand for `reasoning.effort`) accept, the AI SDK's reasoning levels without `provider-default` (the variable unset) and `max` (an Anthropic level OpenAI-compatible endpoints do not know); a model that does not support a level may refuse the call or ignore it, so check the model's accepted levels before setting one. The grader of `askfolio eval` does not read it. | 05 |
| `ASKFOLIO_LLM_TIMEOUT_MS` | int ≥ 1000 | `180000` | no | Timeout of one model step, whatever provider serves it (D3). A step may write up to `ASKFOLIO_MAX_OUTPUT_TOKENS` (8 192) tokens, 70 to 140 s at 60 to 120 tokens per second; a silent provider is caught sooner by the first-chunk (40 s) and between-chunk (35 s) timeouts of a streamed step, so this total can be generous (D9). Every call is also bounded by the deadline of its turn or analysis. The grader of `askfolio eval` does not read it. | 05 |
| `ASKFOLIO_LLM_MAX_RETRIES` | int 0–5 | `2` | no | Retries on retryable provider errors (the dead-socket retry is extra), whatever provider serves the call; with two providers a call that failed on both is not retried (`05-agent-runtime.md` section 2.4). The grader of `askfolio eval` does not read it. | 05 |
| `ASKFOLIO_LLM_PRICE_INPUT_PER_MTOK` | decimal ≥ 0 | `1.00` | no | Uncached input price of the OpenAI-compatible provider, used only when it reports no cost. | 05 |
| `ASKFOLIO_LLM_PRICE_CACHE_READ_PER_MTOK` | decimal ≥ 0 | `0.10` | no | Cache read price, same condition. | 05 |
| `ASKFOLIO_LLM_PRICE_CACHE_WRITE_PER_MTOK` | decimal ≥ 0 | `1.25` | no | Cache write price, same condition. | 05 |
| `ASKFOLIO_LLM_PRICE_OUTPUT_PER_MTOK` | decimal ≥ 0 | `5.00` | no | Output price, same condition. | 05 |
| `ASKFOLIO_TURN_TIMEOUT_MS` | int ≥ 10000 | `300000` | no | Total time for one turn, tool loop and validation included. A safety net against a runaway turn, well above the 30 to 70 seconds the longest legitimate investigation measured took (D9). | 05 |
| `ASKFOLIO_DAILY_BUDGET_USD` | decimal ≥ 0 | `4.00` | no | Spend ceiling per UTC day, for the whole service; `0` stops all agent work. Each visitor is bounded by their own ceiling below (D9), so the day's budget serves several visitors instead of protecting against one. Raising the default weakens a cost ceiling, which only the owner decides (`AGENTS.md` rule 12). | 05, 06 |
| `ASKFOLIO_VISITOR_DAILY_BUDGET_USD` | decimal ≥ 0.01 | `1.00` | no | Spend ceiling per visitor (the IP hash of the UTC day) and per UTC day (D9): once the visitor's recorded spend of the day reaches it, their chat turns, job-offer analyses and session creations are refused with `429 rate_limited` until 00:00 UTC (`03-api-contract.md` sections 2.1 and 2.2). No reservation: the last admitted turn may pass it by its own cost. Clients see only the visitor's share of it, a whole percentage, never an amount. Keep it at a quarter of the daily budget or less, and raise the daily budget before this ceiling. A deployment that wants no ceiling per visitor sets it to its daily budget's value. At least 0.01, since at 0 every visitor would be refused as at a quota while health says the service is fine; the daily budget at `0` is the kill switch. | 05, 06 |

### 2.3 Judge

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_JUDGE_API_KEY` | secret | — | when the snapshot has a `private` project | OpenAI key for the Decisions API. Optional while the snapshot has only `public` and `summary-only` projects. Without it, a snapshot containing a `private` project is refused: at startup the service exits with an error (`02-architecture.md` section 5.3). | 05, 06 |
| `ASKFOLIO_JUDGE_BASE_URL` | URL | `https://api.openai.com/v1` | no | Decisions API base; change for regional processing. | 05 |
| `ASKFOLIO_JUDGE_MODEL` | string | `gpt-6-luna` | no | Decision model (the only one offered in the beta). | 05 |
| `ASKFOLIO_JUDGE_THRESHOLD` | decimal 0–1 | `0.4` | no | Reject when the predicate probability is at or above it. | 05 |
| `ASKFOLIO_JUDGE_MAX_REWRITES` | int 0–3 | `2` | no | Rewrites before the fixed refusal. | 05 |
| `ASKFOLIO_JUDGE_TIMEOUT_MS` | int ≥ 1000 | `10000` | no | Judge call timeout, per attempt; a timed-out attempt is not retried. On a turn under validation it ends the turn with `error` `service_unavailable` (D8), unless another call of the same round rejected the candidate, which is then rewritten; never with an unchecked answer. On the optional observation of a public answer it changes nothing of what was delivered. | 05 |
| `ASKFOLIO_JUDGE_PRICE_INPUT_PER_MTOK` | decimal ≥ 0 | `0.10` | no | For the judge cost estimate. | 05 |
| `ASKFOLIO_JUDGE_OBSERVE_PUBLIC` | boolean | `false` | no | Judge streamed public-file answers after delivery, log only. | 05 |

### 2.4 Tool loop and tools

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_MAX_TOOL_STEPS` | int 1–200 | `60` | no | Model steps per turn; the last one is forced to answer. Guards against a runaway loop: the most demanding legitimate question measured took 17 steps (D9). | 05 |
| `ASKFOLIO_MAX_OUTPUT_TOKENS` | int 64–8192 | `8192` | no | Output cap per step. Room for a reasoning model's reasoning tokens, which count against it, and for a long answer; guards against an answer that runs on (D9). A reasoning model can spend a small cap on reasoning alone; the longest demanding answer measured was about 6 500 characters, under 2 000 tokens. | 05 |
| `ASKFOLIO_MAX_TOOL_CALLS_PER_STEP` | int 1–20 | `20` | no | Calls executed per step. Guards against a step that fans out without end, above the parallel calls of a legitimate step (D9). | 05 |
| `ASKFOLIO_TOOL_RESULT_MAX_BYTES_PER_TURN` | int ≥ 8192 | `1048576` (1 MiB) | no | Total serialised tool output per turn. Guards against a loop that reads without end, and bounds the tool results a turn holds in memory: twice the most a measured answer read, 482 KiB (D9). | 05 |
| `ASKFOLIO_TOOL_READ_MAX_LINES` | int 20–2000 | `2000` | no | Lines per `read_file` call: a source file is read whole in one call, which takes fewer steps and costs less than reading it in windows (D9). | 05 |
| `ASKFOLIO_TOOL_SEARCH_MAX_MATCHES` | int 1–500 | `200` | no | Matches per `search_files` call (at most 50 per file, `SEARCH_MAX_COUNT_PER_FILE`); bounds one result, well above what a legitimate question measured needed (D9). | 05 |
| `ASKFOLIO_TOOL_SEARCH_TIMEOUT_MS` | int 100–30000 | `3000` | no | ripgrep wall-clock limit. Stops a search that runs long (a large project, a costly pattern). An estimate, not measured, for a search within one project: it reads at most that project's filtered text, 20 MiB at the build's default limit, which ripgrep scans in a fraction of a second from the page cache, so 3 s leaves room for a cold read after a resume. A search from the root of the view in scope `all` (a chat turn, or a job-offer evidence phase) spans every project of the view and may reach the limit: it then returns its partial results with `truncated: true` and a note saying the search stopped after 3000 ms, and the model narrows the search (a path or a glob). | 05 |
| `ASKFOLIO_TOOL_LIST_MAX_ENTRIES` | int 10–2000 | `1000` | no | Entries per `list_files` page; bounds one result, and `nextOffset` pages the rest (D9). | 05 |
| `ASKFOLIO_MAX_TURN_COST_USD` | decimal 0.01–10 | `0.50` | no | The spend net of one question: once the cost of the turn's model calls so far (the ledger's cost: provider-reported, or the configured prices) reaches it, the next step is forced to answer, as at the step ceiling (`05-agent-runtime.md` section 4). Applies to the tool loop of a chat turn and of job-offer phase B; the rewrite, job-offer phases A and C and the judge are not counted (they have their own bounds). Several times what a demanding question measured cost, 0.03 to 0.12 USD (D9). At least 0.01, since at 0 every turn would be forced to answer at its first step; at most 10, two and a half times the default daily budget, for an operator who wants no net per question. | 05 |

### 2.5 Quotas and conversations

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_MAX_MESSAGE_CHARS` | int 100–20000 | `4000` | no | Visitor message length. | 03, 06 |
| `ASKFOLIO_MAX_TURNS_PER_CONVERSATION` | int 1–200 | `40` | no | Turns before a new conversation is required. | 05, 06 |
| `ASKFOLIO_CONVERSATION_CONTEXT_CHARS` | int ≥ 2000 | `24000` | no | History replayed to the model, whole turns, newest first. About ten exchanges of ordinary answers; it bounds what every step of a turn sends again. Longer answers push earlier turns out sooner; measure real conversations before changing it. | 05 |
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
| `ASKFOLIO_JOB_OFFER_MAX_STEPS` | int 1–20 | `12` | no | Tool steps in the evidence phase of an analysis. More than twice the 5 steps a measured analysis used; the phase has the wider reads and searches of the chat tools (D9). | 09 |
| `ASKFOLIO_JOB_OFFER_TIMEOUT_MS` | int ≥ 10000 | `150000` | no | Total time for one analysis after the stream opens. Measured analyses took 14 to 31 s, so 150 s is about five times the slowest; it also bounds every model call of the analysis below `ASKFOLIO_LLM_TIMEOUT_MS`. | 03, 09 |
| `ASKFOLIO_PDF_MAX_BYTES` | int ≥ 1024 | `5242880` (5 MiB) | no | Upload size, enforced while streaming. | 06, 09 |
| `ASKFOLIO_PDF_MAX_PAGES` | int 1–200 | `20` | no | Page count; above it `422 document_unreadable`. | 06, 09 |
| `ASKFOLIO_PDF_MAX_CHARS` | int ≥ 1000 | `30000` | no | Extracted text is truncated to this length. | 09 |
| `ASKFOLIO_PDF_TIMEOUT_MS` | int ≥ 1000 | `10000` | no | Worker is killed after this time. | 06, 09 |
| `ASKFOLIO_PDF_MAX_MEMORY_MB` | int 32–512 | `128` | no | Worker heap limit. | 06, 09 |
| `ASKFOLIO_PDF_CONCURRENCY` | int ≥ 1 | `1` | no | Extraction workers running at once; extra requests wait in a FIFO queue. | 09 |

Memory on the 512 MB VM (D15): the PDF worker at its kill ceiling takes about 200 MiB with these defaults (`ASKFOLIO_PDF_MAX_MEMORY_MB` + `PDF_WORKER_RSS_OVERHEAD_MB` + one 20 ms check tick), and the generic image bounds the service's V8 heap with `NODE_OPTIONS="--max-old-space-size=160 --max-semi-space-size=8"` (old space 160 MiB plus a young generation of 3 × 8 MiB, 184 MiB in all; `NODE_OPTIONS` is an image setting, not an Askfolio variable). In MiB: guest kernel and Fly reservation about 51 (measured, `06-security-and-abuse.md` section 7) + Node's file-backed pages 60 + the service outside its heap 31 + its heap ceiling 184 + the worker's own memory 166 (200 less the 34 MiB of pages it shares with the service) = about 492, within 512. The service's heap ceiling also holds what the turns in flight accumulate: at `ASKFOLIO_TOOL_RESULT_MAX_BYTES_PER_TURN` (1 MiB) and the turn timeout, an estimated 8 to 12 MiB per turn (tool results and their transient copies, and the streamed text and reasoning the AI SDK buffers until the turn ends), so 8 concurrent turns stay under the heap ceiling, and their encoded request bodies, outside the heap, take about 10 MiB of the margin (`06-security-and-abuse.md` section 7). Raising `ASKFOLIO_PDF_MAX_MEMORY_MB` or `ASKFOLIO_PDF_CONCURRENCY` means redoing this budget (`06-security-and-abuse.md` section 7) and possibly a larger VM.

### 2.7 State store and snapshot

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_SNAPSHOT_DIR` | path | `/snapshot` | no | Read-only directory holding the snapshot, loaded once at startup: baked into the owner image in production, bind-mounted read-only in local development. | 02, 04, 05 |
| `ASKFOLIO_STATE_URL` | URL | dev: empty | Prod | Convex deployment URL (`https://<deployment>.convex.cloud`). Empty, allowed only in development: the service keeps its state in memory for its whole life, which is not degraded mode. Also read by `askfolio log export`. | 05, 07 |
| `ASKFOLIO_STATE_SECRET` | secret, ≥ 32 chars | — | when `ASKFOLIO_STATE_URL` is set | Shared secret sent with every state store call; must equal the Convex environment variable of the same name (section 4). Also read by `askfolio log export`. | 05, 06 |
| `ASKFOLIO_STATE_TIMEOUT_MS` | int 200–30000 | `3000` | no | Deadline of one state store call; past it the service switches to degraded mode. | 05 |
| `ASKFOLIO_STATE_RETRY_MS` | int ≥ 1000 | `30000` | no | Interval of the background probe that brings a degraded service back to Convex. | 05 |
| `ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION` | decimal 0–1 | `0.25` | no | Share of `ASKFOLIO_DAILY_BUDGET_USD` allowed per UTC day in degraded mode, never more than what remained of the day's budget when the state store was last seen; `0` stops agent work while degraded. | 05, 06 |

### 2.8 Development options

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES` | boolean | `false` | no | Development only: writes each candidate the validation layer rejects on a chat turn, its text included, to the log as one `validation_candidate_rejected` line at `info` (`05-agent-runtime.md` section 5.5); `ASKFOLIO_LOG_LEVEL` at `warn` or above hides the lines. Job-offer turns log nothing. `true` with `ASKFOLIO_ENV=production` (the default) is a configuration error; in development it is a startup warning. | 05, 06 |

## 3. CLI (`packages/cli`)

The CLI also reads the variables of section 1, the `ASKFOLIO_LLM_*` ones only for the fallback grader of the evaluation, `eval --grader api` and `eval score --grader api`: its model is `--model`, else `ASKFOLIO_LLM_MODEL` (`07-maintainer-cli.md` section 2.7). By default a run is graded by the owner's local agent and the CLI reads no `ASKFOLIO_LLM_*` variable (D10). No other command calls a model; a card is written by a local agent (`04-snapshot-and-manifest.md` section 6). `eval` (either grader) also reads `ASKFOLIO_ALLOWED_ORIGINS`, for the `Origin` of its requests. For `log export` only, it reads `ASKFOLIO_STATE_URL` and `ASKFOLIO_STATE_SECRET` (section 2.7).

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_PUBLIC_URL` | URL | — | no | Base URL of the deployed service. When set, `push --target fly` checks `GET /v1/health` after the deploy. | 07 |

`07-maintainer-cli.md` may add CLI-only variables (for example a workspace path); they must be registered here.

## 4. Convex deployment environment (`packages/state/convex`)

Code running inside Convex never sees the service's environment. It reads only these Convex environment variables, set with `npx convex env set <name>` on the owner's machine, through one module (`convex/lib/env.ts`) that validates them with `convexEnvSchema` of `@askfolio/shared` (a subset of the same Zod rules and defaults).

| Name | Type | Default | Required | Description | Owner |
|---|---|---|---|---|---|
| `ASKFOLIO_STATE_SECRET` | secret, ≥ 32 chars | — | yes | Same value as the service's. Every public function rejects calls whose `secret` argument differs; without it, every call is rejected. | 05, 06 |
| `ASKFOLIO_LOG_RETENTION_DAYS` | int 1–365 | `30` | no | Question log retention, applied by the hourly retention cron. | 05, 06 |

The variables are read on every call, so `npx convex env set` takes effect without a deployment. When either one is invalid (the secret missing or shorter than 32 characters, the retention out of range), every public function refuses the call with `state_unauthorized` and the retention run fails, so a misconfiguration shows up as degraded mode in the service's health, never as silently weaker access control or retention.

Owner-side settings that are not Askfolio variables and are never read by the service: `CONVEX_DEPLOY_KEY` (owner's machine only, read by the Convex CLI that `askfolio push --target fly` runs), and the Fly region expression of the machine-placement runbook, default `cdg,eu`, passed to `fly machine clone --region` (`07-maintainer-cli.md` section 3.10).

## 5. Notes on budget-related defaults

- `ASKFOLIO_DAILY_BUDGET_USD=4.00`: a ten-turn conversation costs 0.007 to 0.022 USD with the default model, so 4 USD covers roughly 180 to 570 conversations a day (4 / 0.022 = 182, 4 / 0.007 = 571), an order of magnitude above expected traffic (about 300 a month). One question may take a real investigation (D9): a demanding question (checking several claims of a project in its code, tracing a request through its services) costs 0.03 to 0.12 USD with the default model, so 4 USD pays for about 33 to 133 such questions a day (4 / 0.12, 4 / 0.03) on top of nothing else, or for the ordinary conversations above with a few demanding questions among them; still above the expected traffic. Since each visitor is bounded by their own ceiling (next item), the day's budget serves about four visitors at their ceiling, fewer when some had turns in flight as they reached it. The ceilings of one question are safety nets against a runaway loop, not the cost control, which stays with this budget, the visitor's ceiling, the key's limit and the quotas (D9). Set the OpenRouter key's daily limit above the budget as the backstop, about 6 USD with the default (1.5 × the budget, `06-security-and-abuse.md` section 4.1).
- `ASKFOLIO_VISITOR_DAILY_BUDGET_USD=1.00` (D9): a quarter of the default daily budget, the most the operator guidance allows, so one visitor takes about a quarter of the day, plus the turns that were in flight when the ceiling was reached (the worst visitor below), and the others keep the rest. 1 USD pays one visitor about 8 to 33 demanding questions (1 / 0.12 = 8.3, 1 / 0.03 = 33), or 45 to 140 ordinary ten-turn conversations (1 / 0.022 = 45, 1 / 0.007 = 143), far above what one person asks in a day. A deployment that raises the budget keeps the same proportions, for example 1.50 USD per visitor, a daily budget of 6.00 USD and a key limit of 9 USD. People behind one address share one ceiling; a visitor who changes network gets a new one, and the daily budget stays the net above.
- `TURN_RESERVATION_USD=0.05` (a constant, `05-agent-runtime.md` section 9.2): reserved per turn in flight, the price of an ordinary turn, whatever a demanding turn may cost (D9). A larger reservation would refuse every turn of a deployment with a small daily budget (at 0.10, a budget of 0.10 refuses every turn), and in degraded mode a few turns in flight would refuse every new request until one of them finishes. The reservations of other turns in flight never close the day: a request refused while one turn alone would still fit gets a temporary `429 rate_limited` (`Retry-After: 5`), and the day closes (`budget_exhausted` until 00:00 UTC) once the recorded spend leaves no room for one more turn, `total_usd + 0.05 >= ASKFOLIO_DAILY_BUDGET_USD`, compared in micro-dollars rounded against the visitor: the spend and the reservation up, the budget down, and never admitting what the binary sum refuses (`05-agent-runtime.md` section 9.2). **A daily budget must exceed the reservation to serve anything:** at or below 0.05 USD no turn can be admitted, and the day closes from the first request, as `ASKFOLIO_DAILY_BUDGET_USD=0` does. A turn can therefore cost more than it reserved (the worst turn below), and the turns in flight when the budget cuts off can overshoot it; the provider key's limit is the ceiling above.
- **Cost bound** (D9). Three terms: the *admission threshold* is the daily budget, at which the service refuses new requests (the day's recorded spend plus 0.05 USD per turn in flight reaching it refuses; the recorded spend plus one turn's 0.05 USD reaching it closes the day until 00:00 UTC); the *external cap* is the provider key's daily limit, set by the owner at the provider, which refuses the agent's calls; the *judge work* is billed separately, on the judge's own key and project budget at OpenAI.
  - *What is enforced.* The service enforces no token maximum on the input of a model call: the scope block, the history, the earlier output of the turn and the tool results each have their own bound, in characters or bytes, and nothing caps them together in tokens. The only hard maximum of one call is the model's context window. The hard ceilings in money are, in order: the spend net per question (`ASKFOLIO_MAX_TURN_COST_USD`, which stops a turn from starting further steps), the visitor's ceiling (`ASKFOLIO_VISITOR_DAILY_BUDGET_USD`, which stops that visitor's new requests), the admission threshold (which stops new requests), the external cap (which refuses the agent's calls) and the judge project's budget. A figure that rests on an estimator (characters per token) or on a size nothing enforces is an estimate below, not a bound.
  - *Measured.* A demanding question costs 0.03 to 0.12 USD with the default model (provider-reported cost, 16 to 17 steps); a job-offer analysis takes 14 to 31 s.
  - *The worst model call* P = context window × the dearest input price + output cap × the output price. With a context window of 1 048 576 tokens (the default model's, as OpenRouter lists it) and `ASKFOLIO_MAX_OUTPUT_TOKENS` 8 192: at the pessimistic configured defaults, which apply only when the provider reports no cost (the dearer of uncached input, 1.00, and cache write, 1.25 USD per million, so 1.25; output 5.00), P = 1.311 + 0.041 = 1.352 USD; at the default model's prices, P = 0.629 + 0.020 = 0.649 USD. Those prices are the dearest endpoint of `deepseek/deepseek-v4.1-flash-1017` in OpenRouter's catalogue on 2026-12-01, read from its API: 0.60 USD per million input tokens and 2.40 output; the model's listed price, which is its cheapest endpoint's and the one OpenRouter routes to first, is 0.08 and 0.635 (P = 0.089 USD). They change: read them again before relying on the figures. A call of job-offer phase A or C caps its output at 8 000 tokens: 1.351 and 0.648 USD.
  - *What these figures bound.* The net compares the cost the service records, so the figures below bound what is billed only when billing is captured: the provider reports a cost or a usage for every call (OpenRouter does). A call without usage is recorded with no input token (`05-agent-runtime.md` section 9.1), and a transport retry (`ASKFOLIO_LLM_MAX_RETRIES`, and the one retry on a dead connection) is an HTTP attempt the provider may bill without a record of its own; on such an endpoint the net undercounts, and what bounds a turn is its step ceiling: at most 60 calls, each retried as configured, of at most P.
  - *The worst chat turn.* A turn spends less than the net before the call that crosses it, then that call and the forced call, which is the last of the loop whatever it returns (`05-agent-runtime.md` section 4): less than 0.50 + 2P, so 3.20 USD at the configured defaults, 1.80 USD at the default model's prices. On a private project the validation layer adds up to `ASKFOLIO_JUDGE_MAX_REWRITES` (2) rewrites, one call each and not under the net: + 2P, so 5.91 and 3.10 USD, plus the judge work.
  - *The worst job-offer analysis.* Phase A: at most `JOB_OFFER_PHASE_MAX_CALLS` (3) calls, not under the net; phase B: the loop, under the net, less than 0.50 + 2P; phase C: at most 3 calls for the draft and 3 for each of up to 2 rewrites of a withheld report, 9 calls, not under the net. In all less than 0.50 + 2P + 12 × P(8 000): 0.50 + 2.703 + 16.209 = 19.41 USD at the configured defaults, 0.50 + 1.298 + 7.780 = 9.58 USD at the default model's prices, plus the judge work. The analysis's deadline (150 s) ends it long before in practice; that is a time limit, not a money ceiling.
  - *The judge work.* A candidate is judged whole and paragraph by paragraph: up to one call for the whole candidate and one per distinct paragraph, so up to 41 calls for 40 paragraphs (`JUDGE_MAX_PARAGRAPHS`), and up to 3 candidates per turn or report by default, so up to 123 calls, each retried at most once on a failure. No maximum of the judged text is enforced: a chat candidate is the text of every step of the turn, and only the paragraph count is capped, not a paragraph's length. So no bound in USD follows from the service; the ceiling is the spend limit the owner has set on the judge's project at OpenAI, and only if that limit is enforced: a budget that only monitors or alerts stops nothing, and an enforced limit can be passed slightly while it takes effect. The owner checks which one their project has. An estimate: one call costs about 0.0003 USD for an answer of ordinary length (the rubric, about 2 600 characters, and a candidate of a few thousand, at 0.10 USD per million input tokens and 3 characters per token), a typical private answer of a few paragraphs about 0.0005 USD per round. With `ASKFOLIO_JUDGE_OBSERVE_PUBLIC=true` (off by default) each public answer that touched public files is judged once more after `done`, once the turn has released its slot; that call is billed on the judge's key, recorded in the ledger, and skipped when less than 10 % of the day's budget remains.
  - *The worst visitor* (D9). One address may send 400 chat messages and 20 job offers a day (`ASKFOLIO_RATE_IP_PER_DAY`, `ASKFOLIO_RATE_JOB_OFFER_IP_PER_DAY`), and may open enough sessions to fill the 8 concurrency slots; quotas times the worst request are far above any budget. What bounds the visitor is their ceiling: each of their requests is admitted only while their recorded spend of the day is below it, with no reservation, so they spend less than the ceiling before their last admissions, then the requests they have in flight at that moment, at most `ASKFOLIO_MAX_CONCURRENT_STREAMS` (8), the dearest a job-offer analysis. By the mechanisms: less than 1.00 + 8 × 19.41 = 1.00 + 155.28 = 156.3 USD at the configured defaults, 1.00 + 8 × 9.58 = 1.00 + 76.64 = 77.6 USD at the default model's prices, and never more than the worst day below, whose threshold and external cap apply to every visitor together. Measured: a visitor asking one demanding question at a time stops below 1.00 + 0.12 = 1.12 USD, and with eight in flight at once below 1.00 + 8 × 0.12 = 1.96 USD. A visitor with several addresses has a ceiling per address; the daily budget is the net above them.
  - *The worst day.* The admission threshold (4.00 USD), then the overshoot of the requests in flight when it cuts off: at most `ASKFOLIO_MAX_CONCURRENT_STREAMS` (8), and the dearest request that can fill them is a job-offer analysis. By the mechanisms: 4.00 + 8 × 19.41 = 4.00 + 155.28 = 159.3 USD at the configured defaults, 4.00 + 8 × 9.58 = 4.00 + 76.64 = 80.6 USD at the default model's prices, plus the judge work. The visitors' ceilings do not lower this bound: reaching the threshold takes about four visitors at their ceiling with the defaults, fewer when they had turns in flight as they reached it, and the overshoot is the same. In practice the external cap ends it: the provider key's daily limit the owner sets (recommended at 1.5 × the budget, about 6 USD with the default budget) refuses the agent's calls once reached, and only the calls already running may still be billed, at most 8 × P. The judge work is billed separately, on the judge's key, up to its project budget.
  - *Two providers* (D3). The service keeps one ledger and one set of ceilings for both providers; the backstop outside the code becomes one per provider.
    - The OpenAI-compatible provider keeps its key's daily limit.
    - The Anthropic provider has no daily limit and no limit per key: its backstop is the credits themselves, with no payment method, no purchased credit and auto-reload off, so that requests stop when the credits are spent, and, when the credits are shared with other applications, the monthly spend limit of a workspace dedicated to the service (`12-operator-guide.md`).
    - With `ASKFOLIO_ANTHROPIC_BUDGET_WEIGHT` below 1, an Anthropic call counts its cost times the weight against the daily budget and the visitor's ceiling. In real cost, for a weight above 0, the admission threshold becomes the budget divided by the weight when every call is served by Anthropic: 4.00 USD at the default weight of 1; with a budget of 6.00 USD and a weight of 0.15, 40 USD, and a visitor's ceiling of 1.50 USD becomes 10 USD of credits. A weight of 0 is accepted: Anthropic calls then add nothing to the daily budget or to the visitor's ceiling, and the net per question, the quotas and the other protections still apply. The net per question compares real cost and does not move.
    - The worst Anthropic call is P_A = (context window × the cache write price + output cap × the output price) × `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR`, since a prompt above 100 000 tokens is billed at that multiple (1 by default: Claude Sonnet 5.6, the default model, has no such tier). With Claude Sonnet 5.6's prices and a window of 1 000 000 tokens (read the model's window before relying on the figure), P_A = 2.50 + 0.082 = 2.58 USD, above the OpenAI-compatible P above: for a deployment that lists `anthropic`, the worst turn, analysis, visitor and day are computed with P_A in place of P, and the threshold is read in real cost.
    - Another model's P_A is computed the same way, from its own prices, window and factor: Claude Haiku 5.5 (cache write 0.125 and output 0.50 USD per million tokens, factor 5, a window of 200 000 tokens) gives 0.125 + 0.020 = 0.145 USD, far below P, so the figures computed with P bound a deployment on that model too.
    - The worst day becomes the threshold in real cost, then the overshoot of the 8 requests in flight: with Claude Sonnet 5.6's P_A, the worst analysis is 0.50 + 2 × 2.582 + 12 × 2.58 = 36.62 USD, so 4.00 + 8 × 36.62 = 297.0 USD at the default weight, and 40 + 8 × 36.62 = 333.0 USD at a weight of 0.15 with a budget of 6.00 USD. In practice the backstops end it: the key limit for the OpenAI-compatible provider and the credits left for Anthropic, whichever serves.
  - *Expected traffic.* A month of expected traffic costs a few USD.
  - *Estimates, for orientation.* An ordinary context is far below the window: segment 1, a card of up to 40 000 characters, the history (`ASKFOLIO_CONVERSATION_CONTEXT_CHARS`, 24 000), the message (4 000) and the tool results (at most 1 MiB) are about 1.2 million characters with everything full, about 400 000 tokens at 3 characters per token, and the measured demanding turns sent much less. The ledger's estimate for a call without usage counts no input token (`05-agent-runtime.md` section 9.1).
- The `ASKFOLIO_LLM_PRICE_*` defaults are deliberately pessimistic (several times the default model's prices). They only apply when the provider reports no cost; OpenRouter reports it. With another endpoint, set real prices or accept that the budget trips early.
- Quotas are generous for humans (D9): no recruiter sends 60 messages an hour; a script is stopped by per-IP limits and by its visitor's spend ceiling (D9) and, at worst, by the budget.
- `ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION=0.25`: while the state store is unreachable, a day costs at most 4.00 × 0.25 = 1.00 USD with the default budget, plus the turns in flight; the key limit stays the hard backstop. The visitor's ceiling still applies in degraded mode, counted in memory from what the process last saw and replayed on recovery (`05-agent-runtime.md` section 8.5).

## 6. Examples

`.env.example` (development, used by `deploy/docker-compose.yml`):

```dotenv
ASKFOLIO_ENV=development
ASKFOLIO_PORT=8787
ASKFOLIO_ALLOWED_ORIGINS=http://localhost:5173
ASKFOLIO_LLM_BASE_URL=https://openrouter.ai/api/v1
ASKFOLIO_LLM_API_KEY=sk-or-v1-replace-me
ASKFOLIO_LLM_MODEL=deepseek/deepseek-v4.1-flash-1017
# ASKFOLIO_LLM_REASONING_EFFORT=medium
# ASKFOLIO_LLM_PROVIDERS=anthropic,openai-compatible
# ASKFOLIO_ANTHROPIC_API_KEY=sk-ant-replace-me
ASKFOLIO_JUDGE_API_KEY=
ASKFOLIO_TURNSTILE_SITE_KEY=1x00000000000000000000AA
ASKFOLIO_TURNSTILE_SECRET=1x0000000000000000000000000000000AA
ASKFOLIO_SESSION_SECRET=
ASKFOLIO_STATE_URL=
ASKFOLIO_STATE_SECRET=
ASKFOLIO_DAILY_BUDGET_USD=0.50
# A local stack has one visitor, its operator: no ceiling per visitor below the daily budget (D9).
ASKFOLIO_VISITOR_DAILY_BUDGET_USD=0.50
ASKFOLIO_LOG_LEVEL=debug
# ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES=true
```

With `ASKFOLIO_STATE_URL` empty, the development service keeps its state in memory. `ASKFOLIO_LLM_REASONING_EFFORT` stays commented out to keep the provider's default (section 2.2). The two Anthropic lines stay commented out unless the stack should use Anthropic's Messages API (D3): uncommented, Anthropic is the main provider and the OpenAI-compatible endpoint the fallback. The Anthropic model, effort and prices default to Claude Sonnet 5.6 at effort `medium` and its list prices; with another `ASKFOLIO_ANTHROPIC_MODEL`, set its four prices, and `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR` only when its price list has a long-prompt tier (section 2.2). `ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES` stays commented out except while tuning the rubric (`12-operator-guide.md` section 7); it never goes in `fly.toml` or `fly secrets`, where the service would refuse to start. To develop against Convex, deploy `packages/state` to a development deployment (`pnpm --filter @askfolio/state exec convex dev --once` with its development deploy key) and set both state variables to it; only `askfolio push --target fly` deploys to production.

`deploy/docker-compose.yml` (excerpt):

```yaml
services:
  askfolio:
    build: { context: .., dockerfile: deploy/Dockerfile }
    env_file: ../.env
    ports: ["127.0.0.1:8787:8787"]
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
    ports: ["127.0.0.1:5173:80"]
```

`../snapshot` is the directory written by `askfolio push --target local:<askfolio checkout>/snapshot`; restart the `askfolio` service after each push. Both ports are published on `127.0.0.1` only: the stack runs with the Turnstile test keys, so it is reachable from this machine and no other.

Fly production. Secrets go through `fly secrets`; non-secret values go in the `[env]` section of `fly.toml`, which has no `[[mounts]]` section (D15):

```sh
fly secrets set \
  ASKFOLIO_LLM_API_KEY=sk-or-v1-... \
  ASKFOLIO_ANTHROPIC_API_KEY=sk-ant-... \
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
  ASKFOLIO_DAILY_BUDGET_USD = "4.00"
  ASKFOLIO_VISITOR_DAILY_BUDGET_USD = "1.00"
  ASKFOLIO_LLM_PROVIDER_OPTIONS = '{"provider":{"data_collection":"deny","zdr":true,"require_parameters":true,"preferred_min_throughput":100,"preferred_max_latency":1,"sort":{"by":"price","partition":"none"}}}'
  # With Anthropic as a provider (D3): its key in fly secrets, then
  # ASKFOLIO_LLM_PROVIDERS = "anthropic,openai-compatible"
```

`ASKFOLIO_ANTHROPIC_API_KEY` is set only with Anthropic as a provider (`12-operator-guide.md` section 12).

The [OpenRouter routing](https://openrouter.ai/docs/guides/routing/provider-selection) example above prefers endpoints with a median throughput of at least 100 tokens/s (`preferred_min_throughput`) and a median latency of at most 1 second (`preferred_max_latency`). Adjust both targets for your model. OpenRouter tries the cheapest qualifying endpoints first and keeps slower ones as fallbacks. With `partition: "none"`, the price sort spans all models in a request. This has no effect on grouping for a single model.

Setting `ASKFOLIO_LLM_PROVIDER_OPTIONS` replaces the service defaults. Keep `data_collection`, `zdr` and `require_parameters` as shown to retain the privacy and parameter requirements. For an explicit provider order, see [the runtime guide, section 2.2](05-agent-runtime.md#22-provider-options-passthrough).

## 7. Validation rules (Zod, in prose)

- The schema parses `process.env` once at startup. Any failure prints one line per invalid variable (name and rule, never the value) and exits with code 1. The service never starts with an invalid configuration.
- An empty value means unset, for every variable except `ASKFOLIO_CLIENT_IP_HEADER`, where it selects the socket address.
- Numbers are plain decimal strings: an `int` is an optional sign and digits; a `decimal` is an optional sign, then digits with an optional fraction (`1.`, `1.5`) or a fraction alone (`.5`), so `+1.5` is accepted too; `1e3`, `0x10`, `Infinity` and surrounding spaces are errors. The value must be finite and respect the integer and range constraints in the tables. Booleans accept only `true` or `false`. Enums are case-sensitive.
- URLs must parse with `new URL()`; in production `ASKFOLIO_LLM_BASE_URL`, `ASKFOLIO_ANTHROPIC_BASE_URL`, `ASKFOLIO_JUDGE_BASE_URL` and `ASKFOLIO_STATE_URL` must be `https`. Origins in `ASKFOLIO_ALLOWED_ORIGINS` are normalised to `scheme://host[:port]`; a path, query, wildcard or trailing slash is an error.
- `ASKFOLIO_LLM_PROVIDER_OPTIONS` must parse as JSON and be an object (not an array or scalar), at most 4 KiB.
- `ASKFOLIO_LLM_PROVIDERS` lists one or two of `openai-compatible` and `anthropic`, comma-separated without spaces; an unknown provider, a provider listed twice or more than two is an error (D3). **Every environment**: the key of each listed provider is required, `ASKFOLIO_LLM_API_KEY` for `openai-compatible` and `ASKFOLIO_ANTHROPIC_API_KEY` for `anthropic`; the other one is not. With `ASKFOLIO_ANTHROPIC_MODEL` other than `claude-sonnet-5-6`, each unset `ASKFOLIO_ANTHROPIC_PRICE_*` takes the pessimistic default of the matching `ASKFOLIO_LLM_PRICE_*`, and the warning `default_llm_prices` names them when `anthropic` is listed. An unset `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR` is 1 whatever the model, with no warning (D3). A factor below 1, or not a number, is an error.
- **Required in production**: the key of each listed provider (above), `ASKFOLIO_SESSION_SECRET` (at least 32 characters), `ASKFOLIO_TURNSTILE_SECRET`, `ASKFOLIO_TURNSTILE_SITE_KEY`, `ASKFOLIO_ALLOWED_ORIGINS` (non-empty), `ASKFOLIO_STATE_URL`. Turnstile test keys are rejected in production, and so is `ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES=true`: a production log leaves the machine, and a rejected candidate may hold private code.
- **State store, every environment**: when `ASKFOLIO_STATE_URL` is set, `ASKFOLIO_STATE_SECRET` is required and at least 32 characters. Whether Convex answers is not a configuration check: an unreachable store at startup means degraded mode, not a refusal to start.
- **Judge key, every environment**: `ASKFOLIO_JUDGE_API_KEY` is not checked by the Zod schema alone but against the snapshot: it is mandatory as soon as the snapshot to load contains a `private` project. Startup with such a snapshot and no key is fatal (exit code 1) (`02-architecture.md` section 5.3).
- **Development** (`ASKFOLIO_ENV=development`): an empty `ASKFOLIO_STATE_URL` selects the in-memory state store (warning logged); Turnstile variables default to Cloudflare's always-pass test keys; an empty `ASKFOLIO_SESSION_SECRET` is replaced by a random value per process (warning logged); `ASKFOLIO_ALLOWED_ORIGINS` defaults to the demo page origin, `http://localhost:5173`; `ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES=true` is allowed, with a warning that the log may then hold private code. The key of each listed provider stays required for the service; automated tests do not load the environment and use the mock model.
- Secret fields (`*_API_KEY`, `*_SECRET`) are typed as redacted strings: their `toString` and JSON serialisation yield `[redacted]`. A secret's minimum length counts Unicode code points, not UTF-16 units.
- An invalid `ASKFOLIO_ENV` is reported like any invalid variable, and the production rules apply to the rest of the check, so a typo never relaxes them.
- Unknown variables starting with `ASKFOLIO_` produce a startup warning, to catch typos. A name that another component reads (the service's `ASKFOLIO_TURNSTILE_SECRET` in the CLI, for example) is a warning in the service and a debug line in the CLI, shown with `--verbose` or `ASKFOLIO_LOG_LEVEL=debug`: the local stack's `.env` is also the file an operator loads for `askfolio eval` (`12-operator-guide.md` section 7), so the service's names are expected there; a name no component reads stays a warning in both.
- The parsed configuration is frozen and passed explicitly; no module reads `process.env` directly.
