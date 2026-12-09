// Limit defaults: the single source of every number in docs/10-configuration-reference.md, and
// the named constants for the fixed values that have no environment variable (S27). Every
// ceiling used by a package comes from here (AGENTS.md rule 11).

/** Range and default of one numeric `ASKFOLIO_*` variable (docs/10, "Type" and "Default"). */
export type LimitSpec = {
  readonly default: number;
  readonly min: number;
  /** Inclusive upper bound; `Number.MAX_SAFE_INTEGER` when the table gives only a lower bound. */
  readonly max: number;
  /** `true` for `int`, `false` for `decimal`. */
  readonly integer: boolean;
};

const UNBOUNDED = Number.MAX_SAFE_INTEGER;

function int(defaultValue: number, min: number, max: number = UNBOUNDED): LimitSpec {
  return Object.freeze({ default: defaultValue, min, max, integer: true });
}

function decimal(defaultValue: number, min: number, max: number = UNBOUNDED): LimitSpec {
  return Object.freeze({ default: defaultValue, min, max, integer: false });
}

/** Every numeric variable of docs/10 with its default and range. */
export const LIMIT_SPECS = Object.freeze({
  // §1 Both components
  // One model call (D29): a step of 8 192 output tokens at 60 to 120 tokens per second takes 70 to
  // 140 s. The first-chunk and between-chunk timeouts catch a silent provider, so this total can be
  // generous.
  ASKFOLIO_LLM_TIMEOUT_MS: int(180_000, 1000),
  ASKFOLIO_LLM_MAX_RETRIES: int(2, 0, 5),
  // §2.1 HTTP, sessions, bot check
  ASKFOLIO_PORT: int(8787, 1, 65_535),
  ASKFOLIO_MAX_JSON_BODY_BYTES: int(65_536, 1024),
  ASKFOLIO_SESSION_TTL_SECONDS: int(7200, 300, 86_400),
  // §2.2 Agent model and cost
  ASKFOLIO_LLM_PRICE_INPUT_PER_MTOK: decimal(1.0, 0),
  ASKFOLIO_LLM_PRICE_CACHE_READ_PER_MTOK: decimal(0.1, 0),
  ASKFOLIO_LLM_PRICE_CACHE_WRITE_PER_MTOK: decimal(1.25, 0),
  ASKFOLIO_LLM_PRICE_OUTPUT_PER_MTOK: decimal(5.0, 0),
  // The Anthropic provider (D34): Claude Haiku 5.5's list prices, for a prompt of at most
  // `ANTHROPIC_LONG_PROMPT_THRESHOLD_TOKENS`. With another `ASKFOLIO_ANTHROPIC_MODEL`, a price left
  // unset takes the pessimistic default of the matching `ASKFOLIO_LLM_PRICE_*` instead (docs/10 §2.2).
  ASKFOLIO_ANTHROPIC_PRICE_INPUT_PER_MTOK: decimal(0.1, 0),
  ASKFOLIO_ANTHROPIC_PRICE_CACHE_READ_PER_MTOK: decimal(0.01, 0),
  ASKFOLIO_ANTHROPIC_PRICE_CACHE_WRITE_PER_MTOK: decimal(0.125, 0),
  ASKFOLIO_ANTHROPIC_PRICE_OUTPUT_PER_MTOK: decimal(0.5, 0),
  // What an Anthropic call whose prompt exceeds `ANTHROPIC_LONG_PROMPT_THRESHOLD_TOKENS` costs, as
  // a multiple of the four prices above (D36): Claude Haiku 5.5's tier by default, whatever the
  // model, so that a model whose price list is not stated is over-counted, never under-counted
  // (AGENTS.md rule 12). 1 says the model has no such tier.
  ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR: decimal(5, 1),
  // What an Anthropic call counts against the daily budget and the visitor's ceiling, as a
  // fraction of its cost (D34): 1 counts it whole; the recorded cost and the spend net of a turn
  // stay the real cost.
  ASKFOLIO_ANTHROPIC_BUDGET_WEIGHT: decimal(1, 0, 1),
  // Safety net against a runaway turn (D29): the longest legitimate investigation measured took
  // 30 to 70 seconds.
  ASKFOLIO_TURN_TIMEOUT_MS: int(300_000, 10_000),
  // The day's budget serves several visitors, since each is bounded by their own ceiling below
  // (D31, the owner's decision of 2026-12-04 under AGENTS.md rule 12; 2.00 before). 0 stops all
  // agent work (the manual kill switch).
  ASKFOLIO_DAILY_BUDGET_USD: decimal(4.0, 0),
  // The spend ceiling per visitor (the IP hash of the UTC day) and per UTC day (D31): one visitor
  // stops at it, plus the turns they had in flight when they reached it. A quarter of the default daily budget, the most the
  // guidance allows. At least 0.01, never 0: at 0 every visitor would be refused as a quota while
  // health says the service is fine; the daily budget at 0 is the kill switch. A deployment that
  // wants no ceiling per visitor sets it to its daily budget's value.
  ASKFOLIO_VISITOR_DAILY_BUDGET_USD: decimal(1.0, 0.01),
  // §2.3 Judge
  ASKFOLIO_JUDGE_THRESHOLD: decimal(0.4, 0, 1),
  ASKFOLIO_JUDGE_MAX_REWRITES: int(2, 0, 3),
  ASKFOLIO_JUDGE_TIMEOUT_MS: int(10_000, 1000),
  ASKFOLIO_JUDGE_PRICE_INPUT_PER_MTOK: decimal(0.1, 0),
  // §2.4 Tool loop and tools. The ceilings of one question are safety nets against a runaway loop,
  // not rations (D29): each sits well above what the most demanding legitimate question measured
  // needed (17 steps, 31 tool calls, files of a few hundred lines read whole), and the daily budget,
  // the provider key's limit and the quotas carry the cost control (D7).
  ASKFOLIO_MAX_TOOL_STEPS: int(60, 1, 200),
  ASKFOLIO_MAX_OUTPUT_TOKENS: int(8192, 64, 8192),
  ASKFOLIO_MAX_TOOL_CALLS_PER_STEP: int(20, 1, 20),
  ASKFOLIO_TOOL_RESULT_MAX_BYTES_PER_TURN: int(1_048_576, 8192),
  ASKFOLIO_TOOL_READ_MAX_LINES: int(2000, 20, 2000),
  ASKFOLIO_TOOL_SEARCH_MAX_MATCHES: int(200, 1, 500),
  ASKFOLIO_TOOL_SEARCH_TIMEOUT_MS: int(3000, 100, 30_000),
  ASKFOLIO_TOOL_LIST_MAX_ENTRIES: int(1000, 10, 2000),
  // The spend net of one question (D29): several times what a demanding question measured cost
  // (0.03 to 0.12 USD). At least 0.01, never 0: at 0 every turn would be forced to answer at its
  // first step. At most 10, two and a half times the default daily budget: an operator who wants no
  // net per question sets it there, and the daily budget is then the bound.
  ASKFOLIO_MAX_TURN_COST_USD: decimal(0.5, 0.01, 10),
  // §2.5 Quotas and conversations
  ASKFOLIO_MAX_MESSAGE_CHARS: int(4000, 100, 20_000),
  ASKFOLIO_MAX_TURNS_PER_CONVERSATION: int(40, 1, 200),
  ASKFOLIO_CONVERSATION_CONTEXT_CHARS: int(24_000, 2000),
  ASKFOLIO_SESSION_MAX_MESSAGES: int(120, 1),
  ASKFOLIO_RATE_SESSION_PER_HOUR: int(60, 1),
  ASKFOLIO_RATE_IP_PER_HOUR: int(120, 1),
  ASKFOLIO_RATE_IP_PER_DAY: int(400, 1),
  ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR: int(20, 1),
  ASKFOLIO_RATE_JOB_OFFER_PER_SESSION: int(5, 0),
  ASKFOLIO_RATE_JOB_OFFER_IP_PER_DAY: int(20, 0),
  ASKFOLIO_MAX_OFF_TOPIC_PER_SESSION: int(10, 1),
  ASKFOLIO_MAX_CONCURRENT_STREAMS: int(8, 1),
  ASKFOLIO_MAX_STREAMS_PER_SESSION: int(1, 1),
  // §2.6 Job offers and PDFs
  ASKFOLIO_JOB_OFFER_MAX_CHARS: int(30_000, 1000),
  ASKFOLIO_JOB_OFFER_MIN_CHARS: int(200, 1),
  ASKFOLIO_JOB_OFFER_MAX_BODY_BYTES: int(131_072, 1024),
  ASKFOLIO_JOB_OFFER_MAX_REQUIREMENTS: int(15, 1, 15),
  ASKFOLIO_JOB_OFFER_MAX_STEPS: int(12, 1, 20),
  ASKFOLIO_JOB_OFFER_TIMEOUT_MS: int(150_000, 10_000),
  ASKFOLIO_PDF_MAX_BYTES: int(5_242_880, 1024),
  ASKFOLIO_PDF_MAX_PAGES: int(20, 1, 200),
  ASKFOLIO_PDF_MAX_CHARS: int(30_000, 1000),
  ASKFOLIO_PDF_TIMEOUT_MS: int(10_000, 1000),
  ASKFOLIO_PDF_MAX_MEMORY_MB: int(128, 32, 512),
  ASKFOLIO_PDF_CONCURRENCY: int(1, 1),
  // §2.7 State store
  ASKFOLIO_STATE_TIMEOUT_MS: int(3000, 200, 30_000),
  ASKFOLIO_STATE_RETRY_MS: int(30_000, 1000),
  ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION: decimal(0.25, 0, 1),
  // §4 Convex deployment environment
  ASKFOLIO_LOG_RETENTION_DAYS: int(30, 1, 365),
} satisfies Record<`ASKFOLIO_${string}`, LimitSpec>);

export type LimitName = keyof typeof LIMIT_SPECS;

/** The default of every numeric variable, keyed by variable name. */
export const LIMIT_DEFAULTS: { readonly [N in LimitName]: number } = Object.freeze(
  Object.fromEntries(Object.entries(LIMIT_SPECS).map(([name, spec]) => [name, spec.default])) as {
    [N in LimitName]: number;
  },
);

// Fixed values without an environment variable (S27). Named here so no package hard-codes them.

/**
 * Budget reserved per agent turn in flight in the process, in USD (docs/05 §9.2): the price of an
 * ordinary turn. Unchanged by D29: a larger reservation would refuse every turn of a deployment
 * with a small daily budget, and of a deployment in degraded mode with a few turns in flight. A
 * turn may cost more than it reserved (up to `ASKFOLIO_MAX_TURN_COST_USD` and the steps after it),
 * so the turns in flight when the daily budget cuts off can overshoot it; the provider key's limit
 * is the ceiling above (docs/10 §5). It is also the closing threshold of a day (task 63): once
 * the recorded spend plus one reservation reaches the budget, no turn can be admitted and the day
 * closes until 00:00 UTC; a daily budget at or below it serves nothing. The state rules read it
 * from here (bundled into the Convex functions), never from an argument.
 */
export const TURN_RESERVATION_USD = 0.05;
/** Characters per estimated token: `ceil(chars / 3)` tokens when no usage is known (docs/05 §9.1). */
export const CHARS_PER_ESTIMATED_TOKEN = 3;
/** Timeout of one Turnstile Siteverify call (docs/03 §4.3). */
export const TURNSTILE_SITEVERIFY_TIMEOUT_MS = 5000;
/** `Retry-After` of a request refused for want of a concurrency slot (docs/03 §10). */
export const CONCURRENCY_RETRY_AFTER_SECONDS = 5;
/**
 * `Retry-After` of a request refused because the reservations of other turns in flight
 * (`TURN_RESERVATION_USD` each) make the day's recorded spend plus the reservations reach the
 * budget while one turn alone would still fit (docs/05 §9.2, task 63): a temporary
 * `429 rate_limited`, the day stays open. The refusal clears when a turn in flight finishes and
 * records its real cost, the same event that frees a concurrency slot, so it takes the same
 * value: an ordinary turn takes seconds, and clients already read a `Retry-After` of 5 seconds or
 * less as "the service is busy, try again shortly" (docs/14 §3.3), never as the day's end. A retry
 * that is refused again costs no quota and no budget (a refusal writes nothing).
 */
export const RESERVATION_RETRY_AFTER_SECONDS = CONCURRENCY_RETRY_AFTER_SECONDS;
/**
 * The share of the daily budget in use (the degraded allowance in degraded mode) from which the
 * service reports its budget as `near_limit` (docs/03 §2.2, D31): close enough to the end of the
 * day's budget that a visitor is warned the assistant may pause, early enough that the warning
 * comes before the pause. A constant, not a variable: no deployment needs another value.
 */
export const BUDGET_NEAR_LIMIT_FRACTION = 0.75;
/**
 * The visitor's share (docs/03 §2.2) from which the widget draws its gauge (docs/08 §7, D31):
 * below it the gauge would only distract, since most visitors never come close to their ceiling.
 * The headless client's reference example uses the same value (docs/14).
 */
export const VISITOR_SHARE_SHOWN_FROM_PERCENT = 50;
/** The `action` the widget gives its Turnstile challenge, checked by Siteverify (docs/03 §4.3). */
export const TURNSTILE_ACTION = "askfolio_session";
/** AI SDK `timeout.firstChunkMs`: wait for the first streamed chunk of a step (docs/05 §2.4). */
export const LLM_FIRST_CHUNK_TIMEOUT_MS = 20_000;
/** AI SDK `timeout.chunkMs`: wait between two streamed chunks (docs/05 §2.4). */
export const LLM_CHUNK_TIMEOUT_MS = 15_000;
/**
 * The failover (D34, docs/05 §2.6): the time a provider that is not the last of the order has for
 * the first content part of a streamed call before the call goes to the next one. The next
 * provider then has the whole `LLM_FIRST_CHUNK_TIMEOUT_MS` of its own.
 */
export const LLM_PROVIDER_FIRST_PART_TIMEOUT_MS = 10_000;
/** How long a provider that failed as "down" is tried after the others (D34, docs/05 §2.6). */
export const LLM_PROVIDER_COOLDOWN_MS = 60_000;
/**
 * The long-prompt tier of an Anthropic model (D34, D36, docs/05 §9.1): a request whose prompt
 * (input, cache reads and cache writes) exceeds this many tokens is billed at
 * `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR` times the configured prices, the whole request.
 */
export const ANTHROPIC_LONG_PROMPT_THRESHOLD_TOKENS = 100_000;
/** `keepAliveTimeout` of the dedicated undici `Agent` of `resilientFetch` (docs/05 §2.4). */
export const FETCH_KEEP_ALIVE_TIMEOUT_MS = 10_000;
/** Interval of the wall-clock gap detector of `resilientFetch` (docs/05 §2.4). */
export const FETCH_RESUME_CHECK_INTERVAL_MS = 5000;
/** A gap longer than this between two ticks of the detector is a resume: the agent is recreated. */
export const FETCH_RESUME_GAP_MS = 30_000;
/**
 * `resilientFetch` retries a dead connection only when it failed within this time of the start of
 * the request (a dead pooled socket fails at once); a later failure may come from an upstream
 * already processing the request, which is never resent.
 */
export const FETCH_RETRY_WINDOW_MS = 2000;
/**
 * Wait before the one retry of a judge call answered with HTTP 429 or 5xx, or failed by a
 * connection error (docs/05 §5.3, S81 (c)).
 */
export const JUDGE_RETRY_DELAY_MS = 500;
/**
 * Observation-mode judge calls are skipped when less than this share of the day's budget remains
 * (docs/05 §5.7, §9.3); in degraded mode, of the degraded allowance (S81 (k)).
 */
export const JUDGE_OBSERVE_MIN_REMAINING_FRACTION = 0.1;
/**
 * Paragraphs of one candidate judged on their own, besides the whole candidate (docs/05 §5.3,
 * S81 (m)); a candidate with more fails without a judge call and is rewritten shorter or refused.
 */
export const JUDGE_MAX_PARAGRAPHS = 40;
/** Judge calls of one candidate in flight at once (the whole and its paragraphs, S81 (m)). */
export const JUDGE_PARAGRAPH_CONCURRENCY = 4;
/** Interval of the `: keepalive` SSE comment (docs/03 §8.1). */
export const SSE_KEEPALIVE_INTERVAL_MS = 15_000;
/** An SSE response never outlives its turn deadline plus this margin (docs/06 §4.7). */
export const SSE_STREAM_GRACE_MS = 10_000;
/**
 * At the stream bound, how long the final `error` and `done` may take to reach a client before the
 * response is aborted (included in `SSE_STREAM_GRACE_MS`).
 */
export const SSE_ABORT_FLUSH_MS = 1000;
/** A client treats a stream silent for this long, keepalives included, as dropped (docs/03 §11). */
export const CLIENT_STREAM_STALL_MS = 45_000;
/**
 * The headless client does not restore a stored session that expires within this time (D22,
 * docs/03 §4.2): it removes the entry, and the next send creates a new session.
 */
export const CLIENT_SESSION_RESTORE_MARGIN_MS = 60_000;

// Widget timings (docs/08-widget.md): fixed, without a variable (the widget reads no environment).

/** The widget abandons a `GET /v1/health` request after this long (docs/03 §11, docs/08 §5). */
export const CLIENT_HEALTH_TIMEOUT_MS = 5000;
/** `open()` calls health again when the last result is older than this (docs/08 §5). */
export const WIDGET_HEALTH_MAX_AGE_MS = 300_000;
/** A request without a response after this long shows the `status.waking` label (docs/08 §7). */
export const WIDGET_WAKING_DELAY_MS = 1000;
/** Sources listed under an answer before the `sources.more` control (docs/08 §10). */
export const WIDGET_SOURCES_VISIBLE = 5;
/** `limited` lasts this long when a `429` carries no usable `Retry-After` (S84 (c)). */
export const WIDGET_RETRY_AFTER_FALLBACK_SECONDS = 60;
/** The Turnstile script must load within this time, or the widget shows `session.failed`. */
export const WIDGET_TURNSTILE_LOAD_TIMEOUT_MS = 10_000;
/** A streaming answer is re-rendered at most once per this interval (and per animation frame). */
export const WIDGET_STREAM_RENDER_INTERVAL_MS = 100;
// Markdown given to the parser (S84 (j)): past any bound, the answer is shown as plain text, so a
// pathological answer can neither overflow the parser's stack nor take quadratic time.
/** Longest answer parsed as markdown, in UTF-16 code units. */
export const WIDGET_MARKDOWN_MAX_CHARS = 50_000;
/** Longest run of one marker character (`>`, `*`, `_`, `[`, `]`, backtick, `~`, `<`). */
export const WIDGET_MARKDOWN_MAX_RUN = 32;
/** Most inline delimiters (`*`, `_`, `[`, `]`, backtick, `~`, `<`) outside fenced code blocks. */
export const WIDGET_MARKDOWN_MAX_DELIMITERS = 1000;
/** Most nesting markers (`>`, or `-`, `*`, `+` followed by a space) at the start of one line. */
export const WIDGET_MARKDOWN_MAX_LINE_DEPTH = 16;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

// Retention (docs/05 §8.4), applied by the Convex cron and by MemoryStateStore.

/** Conversations idle for longer than this are deleted. */
export const CONVERSATION_IDLE_RETENTION_MS = 24 * HOUR_MS;
/** Session records are purged this long after their expiry. */
export const SESSION_RETENTION_AFTER_EXPIRY_MS = 24 * HOUR_MS;
/** Rate counters (except `life`) whose window started longer ago than this are deleted. */
export const RATE_COUNTER_RETENTION_MS = 2 * DAY_MS;
/** Spend ledger and daily spend rows older than this many days are deleted. */
export const SPEND_LEDGER_RETENTION_DAYS = 400;
/** Interval of the retention run: the hourly Convex cron, and MemoryStateStore's timer. */
export const RETENTION_INTERVAL_MS = HOUR_MS;
/** Documents deleted per retention mutation before it reschedules itself. */
export const RETENTION_BATCH_SIZE = 500;
/** Rows returned per `question_log.exportPage` call. */
export const QUESTION_LOG_EXPORT_PAGE_SIZE = 500;

// Chunked replay of degraded mode (docs/05 §8.5 "Recovery"): recovery sends what memory recorded
// as a sequence of `spend.replayDegraded` calls, each one within the ceilings below, which keep a
// margin of at least half under the per-mutation limits of Convex.

/** Convex: elements of one array argument. */
export const CONVEX_MAX_ARRAY_ELEMENTS = 8192;
/** Convex: documents one mutation writes (every insert and patch counts). */
export const CONVEX_MAX_DOCUMENTS_WRITTEN = 16_000;
/** Convex: index ranges one mutation reads (every `db.get` and `db.query`). */
export const CONVEX_MAX_INDEX_RANGES_READ = 4096;
/** Elements of each array of one replay call (ledger rows, counters, revoked sessions). */
export const REPLAY_CHUNK_MAX_ELEMENTS = 2000;
/** Documents one replay call may write, each element counted at its worst case. */
export const REPLAY_CHUNK_MAX_WRITES = 4000;
/** Index ranges one replay call may read, each element counted at its worst case. */
export const REPLAY_CHUNK_MAX_READS = 2048;
/** Worst-case writes and index-range reads of `spend.replayDegraded` per element and per call. */
export const REPLAY_COSTS = Object.freeze({
  /** A ledger row: its insert, the day's `daily_spend` read, then inserted or patched. */
  spend: Object.freeze({ writes: 2, reads: 1 }),
  /** A counter: a placeholder session (read, insert, get), the counter (read twice, written) and the `sessions` field it mirrors (read, patch). */
  counter: Object.freeze({ writes: 3, reads: 5 }),
  /** A revocation: a placeholder session (read, insert, get), then the `revoked` patch. */
  revocation: Object.freeze({ writes: 2, reads: 2 }),
  /** The call itself: the day's budget state it returns. */
  call: Object.freeze({ writes: 0, reads: 1 }),
});
/**
 * Deadline of one replay call, used instead of `ASKFOLIO_STATE_TIMEOUT_MS` when that is shorter:
 * a full chunk is thousands of database operations and hundreds of kilobytes.
 */
export const STATE_REPLAY_TIMEOUT_MS = 20_000;
/**
 * A replay call that timed out halves the chunk ceilings for the next probe, at most this many
 * times (1/64: still room for one element of each kind at its worst case); a probe whose every
 * chunk committed restores them.
 */
export const REPLAY_CHUNK_MAX_HALVINGS = 6;

// Fixed bounds of the API contract (docs/03).

/** Maximum length of a Turnstile token in `POST /v1/sessions` (docs/03 §4.1, §4.3). */
export const TURNSTILE_TOKEN_MAX_CHARS = 2048;
/** Maximum length of a session token; longer bearer values are rejected (docs/03 §4.2). */
export const SESSION_TOKEN_MAX_CHARS = 256;
/** Maximum number of entries of a `sources` event (docs/03 §8.2). */
export const SOURCES_MAX_FILES = 50;
/** Maximum size of `ASKFOLIO_LLM_PROVIDER_OPTIONS`, in UTF-8 bytes (docs/10 §7). */
export const LLM_PROVIDER_OPTIONS_MAX_BYTES = 4096;
/** A multipart job-offer body may exceed `ASKFOLIO_PDF_MAX_BYTES` by this many bytes (docs/03 §7). */
export const JOB_OFFER_MULTIPART_OVERHEAD_BYTES = 65_536;
/** The `%PDF-` signature must appear within the first bytes of an upload (docs/09 §2). */
export const PDF_SIGNATURE_WINDOW_BYTES = 1024;

// Job-offer analysis (docs/09-job-offer-analysis.md §2, §4): fixed, without a variable.

/**
 * `maxOutputTokens` of a phase C call (the report, docs/09 §4.3, S49): a cap of its own, sized for
 * up to 15 requirements with their evidence, independent of the per-step
 * `ASKFOLIO_MAX_OUTPUT_TOKENS` (chosen when that was 1,500; it is 8,192 since D29). A length failure
 * is retried once at `JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS`.
 */
export const JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS = 4000;
/**
 * `maxOutputTokens` of a phase A call (the requirements, docs/09 §4.3): sized like phase C, since a
 * reasoning model can spend a small cap on reasoning before writing any text; independent of the
 * per-step `ASKFOLIO_MAX_OUTPUT_TOKENS`, like phase C.
 */
export const JOB_OFFER_REQUIREMENTS_MAX_OUTPUT_TOKENS = 4000;
/**
 * `maxOutputTokens` of the one retry of a phase A or C call that hit its cap
 * (`finishReason: "length"`) with an answer that does not parse, empty or truncated, be it the
 * first call or its schema repair: a length failure, not a schema failure (docs/09 §4.3).
 */
export const JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS = 8000;
/**
 * Model calls of one phase A or C at most (docs/09 §4.3, task 27b): the first, one length retry,
 * one retry of an answer that stopped before its object closed, one repair, never more than this.
 */
export const JOB_OFFER_PHASE_MAX_CALLS = 3;
/** At most this many schema issues of one phase call are listed in a log line (S83 (k)). */
export const JOB_OFFER_LOGGED_ISSUES_MAX = 10;
/** Each logged schema issue (a path and a rule, never a value) is cut at this many characters. */
export const JOB_OFFER_LOGGED_ISSUE_MAX_CHARS = 160;
/**
 * Resident memory a PDF extraction child may use beyond its heap ceiling
 * (`ASKFOLIO_PDF_MAX_MEMORY_MB`), in MiB: the heap flag does not bound array buffers, which a
 * decompression bomb fills, so the parent watches the child's resident set and kills it past
 * heap ceiling + this margin (Linux).
 */
export const PDF_WORKER_RSS_OVERHEAD_MB = 64;
/**
 * Interval of the parent's resident-memory check of a PDF extraction child: a decompression bomb
 * grows by about 20 MiB per tick, the overshoot the worker budget of docs/06 §4.7 allows for.
 */
export const PDF_WORKER_RSS_CHECK_INTERVAL_MS = 20;
/** `Access-Control-Max-Age` of an allowed preflight, in seconds (docs/03 §3). */
export const CORS_MAX_AGE_SECONDS = 600;

// HTTP server of the service (docs/06-security-and-abuse.md §4.7): fixed, without a variable.

/** Node `server.headersTimeout`: time allowed to receive the request headers. */
export const HTTP_HEADERS_TIMEOUT_MS = 10_000;
/**
 * Node `server.requestTimeout`: time allowed to receive a whole request, body included. It does
 * not bound the response, so an SSE stream is not cut by it.
 */
export const HTTP_REQUEST_TIMEOUT_MS = 30_000;
/** Node `server.keepAliveTimeout`: how long an idle kept-alive connection stays open. */
export const HTTP_KEEP_ALIVE_TIMEOUT_MS = 5000;
/** Node `connectionsCheckingInterval`: how often the two request timeouts are checked. */
export const HTTP_CONNECTIONS_CHECK_INTERVAL_MS = 1000;

// Card checks (docs/04-snapshot-and-manifest.md §6.3): fixed by the document, without a variable.

/** Errors listed for one card in the `card check` report (docs/07 §2.10, S68). */
export const CARD_MAX_LISTED_ERRORS = 50;
/**
 * Characters per estimated token in the size line of `card check` (docs/07 §2.10, D24, S101 (h)):
 * an estimate, not a tokenizer's count; the guardrail itself counts characters.
 */
export const CARD_CHARS_PER_ESTIMATED_TOKEN = 4;

/**
 * The token estimate of a card of `chars` characters (code points): `chars / 4`, rounded to the
 * hundred, as `card check` prints it and writes it to `estimatedTokens` (S101 (h)).
 */
export function estimatedCardTokens(chars: number): number {
  return Math.round(chars / CARD_CHARS_PER_ESTIMATED_TOKEN / 100) * 100;
}

// `askfolio push` (docs/07-maintainer-cli.md §2.6): fixed by the CLI, without a variable.

/** Timeout of the `GET /v1/health` request of the verify step of `push --target fly`. */
export const PUSH_HEALTH_TIMEOUT_MS = 15_000;

// `askfolio log export` (docs/07-maintainer-cli.md §2.8): fixed by the CLI, without a variable.

/** Deadline of one `question_log.exportPage` call (at most 500 rows) from the owner's machine. */
export const LOG_EXPORT_CALL_TIMEOUT_MS = 30_000;

// `askfolio eval` (docs/07-maintainer-cli.md §2.7, S04, S88): fixed by the CLI, without a variable.

/** `--service-url` default (docs/07 §2.7). */
export const EVAL_DEFAULT_SERVICE_URL = "http://localhost:8787";
/** `--min-score` default (docs/07 §2.7). */
export const EVAL_DEFAULT_MIN_SCORE = 0.9;
/** `Origin` of every request when `ASKFOLIO_ALLOWED_ORIGINS` is not set in the CLI environment (S04). */
export const EVAL_DEFAULT_ORIGIN = "http://localhost:5173";
/** Deadline of `GET /v1/health` and of `POST /v1/sessions`. */
export const EVAL_REQUEST_TIMEOUT_MS = 30_000;
/**
 * Deadline of one chat or job-offer request, its whole stream included: above the service's own
 * deadlines at their defaults (`ASKFOLIO_TURN_TIMEOUT_MS` 300 s, `ASKFOLIO_JOB_OFFER_TIMEOUT_MS`
 * 150 s) plus their stream grace (`SSE_STREAM_GRACE_MS`), so the service always ends a turn first
 * and the eval reads its `error` rather than a client timeout.
 */
export const EVAL_TURN_TIMEOUT_MS = 360_000;
/** Timeout of one grader call. */
export const EVAL_GRADER_TIMEOUT_MS = 120_000;
/** `max_tokens` of one grader call; room for a reasoning model's reasoning tokens. */
export const EVAL_GRADER_MAX_OUTPUT_TOKENS = 4000;
/** Grader calls per check: a call that fails (HTTP 429, 5xx, network) or answers off schema is retried once. */
export const EVAL_GRADER_ATTEMPTS = 2;
/** Wait before the grader retry. */
export const EVAL_GRADER_RETRY_DELAY_MS = 2000;
/** Characters of the NOTES column of the scorecard; the report keeps the whole notes. */
export const EVAL_NOTES_MAX_CHARS = 120;

// Agent tools (docs/05-agent-runtime.md §3): fixed by the document, without a variable. The
// per-turn and per-call ceilings with a variable are in `LIMIT_SPECS` (§2.4 of docs/10).

/** A tool path longer than this many UTF-8 bytes is refused (docs/05 §3.1). */
export const TOOL_PATH_MAX_BYTES = 512;
/** `list_files` `depth`: default and maximum (docs/05 §3.2). */
export const LIST_FILES_DEFAULT_DEPTH = 1;
export const LIST_FILES_MAX_DEPTH = 3;
/** `search_files` `query` length, in characters (docs/05 §3.3). */
export const SEARCH_QUERY_MAX_CHARS = 200;
/** `search_files` `glob` length, in characters (docs/05 §3.3). */
export const SEARCH_GLOB_MAX_CHARS = 100;
/** A match line is cut to this many characters, then suffixed with `…` (docs/05 §3.3). */
export const SEARCH_TEXT_MAX_CHARS = 300;
/**
 * ripgrep `--max-count`: matches per file (docs/05 §3.3). Wide enough that a search finds the uses
 * of a name in a file without reading it (D29); a file that reaches it makes the result
 * `truncated`, and the match cap of the call still bounds the result.
 */
export const SEARCH_MAX_COUNT_PER_FILE = 50;
/** ripgrep `--max-filesize`: larger files are not searched (docs/05 §3.3, S47). */
export const SEARCH_MAX_FILESIZE = "1M";
/** ripgrep `--threads` (docs/05 §3.3). */
export const SEARCH_THREADS = 2;
/** ripgrep `--regex-size-limit` (docs/05 §3.3). */
export const SEARCH_REGEX_SIZE_LIMIT = "1M";
/** ripgrep `--dfa-size-limit` (docs/05 §3.3). */
export const SEARCH_DFA_SIZE_LIMIT = "10M";
/**
 * ripgrep output read per search: past this many bytes of `--json` output the process is killed
 * and the result is partial (S79). Bounds the memory of one search whatever the matched lines.
 */
export const SEARCH_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
/**
 * `read_file` `limit` when absent (docs/05 §3.4); capped at `ASKFOLIO_TOOL_READ_MAX_LINES`. A
 * source file is read whole in one call: a file read in several windows costs several steps, each
 * of which sends the whole context again (D29).
 */
export const READ_FILE_DEFAULT_LIMIT = 2000;
/**
 * A `read_file` line is cut to this many characters, then suffixed with `…` (docs/05 §3.4): above
 * any line of hand-written code; it guards against minified or generated lines.
 */
export const READ_FILE_LINE_MAX_CHARS = 2000;
/**
 * A `read_file` window stops before its `content` passes this many UTF-8 bytes (docs/05 §3.4): a
 * window of 2,000 lines of ordinary code fits; one read of a file of long lines cannot take the
 * whole per-turn tool-result ceiling (D29).
 */
export const READ_FILE_MAX_CONTENT_BYTES = 256 * 1024;
