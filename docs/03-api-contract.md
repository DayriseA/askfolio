# 03 — API contract

This document is the complete HTTP contract between the widget (or any client) and the service. Names, error codes and SSE event names come from `docs/02-architecture.md`, which wins on any disagreement. Schemas below are written as TypeScript types; the normative Zod schemas live once in `packages/shared` and must match them.

## 1. Conventions

- Base URL: the owner's service origin, for example `https://askfolio-jane.fly.dev`. Every path is under `/v1`.
- JSON bodies are UTF-8. Responses that are not streams carry `Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- Times are ISO 8601 UTC strings (`2026-10-20T15:12:00Z`) unless a field says "seconds since epoch".
- Text received from the visitor is normalised before any check: lone surrogates replaced with U+FFFD (`String.prototype.toWellFormed()`), Unicode NFC, C0/C1 control characters removed except `\n` and `\t`, leading and trailing whitespace trimmed. Character limits count Unicode code points after normalisation.
- Client IP, used for per-IP counters, is read from `Fly-Client-IP` when present (header name configurable with `ASKFOLIO_CLIENT_IP_HEADER`), otherwise from the socket. `X-Forwarded-For` is never trusted; a header value that is not one address (a list, a name) is ignored and the socket address used. An IPv4-mapped IPv6 address (`::ffff:a.b.c.d`) counts as its IPv4 address, so IPv4 clients behind a dual-stack socket keep one key each; other IPv6 addresses are aggregated to their /64. IPs are hashed with a daily salt before storage (owned by `docs/06-security-and-abuse.md`).
- Request bodies are strict: a field the contract does not define is `400 invalid_request`. Responses and SSE payloads may gain fields, which a client ignores (below), so a newer service does not break an older client.
- Unknown path: `404 not_found`. Known path, wrong method: `405 invalid_request` with an `Allow` header.
- A client does not break on what it does not know: it ignores a field it does not know, and it reads a `budget` value it does not know as `"ok"` (section 9). The widget, the headless client and the schemas of `packages/shared` follow this rule.

### 1.1 Shared types

```ts
type Scope = "profile" | "all" | `project:${string}`; // project id: /^[a-z0-9][a-z0-9-]{0,63}$/
type Tier = "public" | "private" | "summary-only";
type ConversationId = string; // /^c_[A-Za-z0-9_-]{22}$/  (128 random bits, base64url)
type TurnId = string;         // /^t_[A-Za-z0-9_-]{22}$/
type ErrorBody = {
  error: { code: ErrorCode; message: string };
  limit?: "visitor_daily_budget";        // section 2.2: a 429 at the visitor's spend ceiling
  visitorShare?: VisitorShare;           // section 2.2: refusals by admission in the state store
  budget?: Budget;
};
type VisitorShare = number;              // whole percentage, 0..100 (section 2.2)
type Budget = "ok" | "near_limit" | "exhausted"; // sections 2.2 and 9
```

`message` in `ErrorBody` is English, human readable, never contains snapshot content, and is not meant to be shown verbatim; the widget maps `code` to its own localised copy.

## 2. Error codes

| Code | HTTP | Raised by | Meaning | `Retry-After` |
|---|---|---|---|---|
| `invalid_request` | 400 (405 for wrong method) | all POST | Body does not match the schema, missing field, empty message, unknown `conversationId` format, scope differs from the conversation's scope, text below minimum length. | no |
| `invalid_scope` | 400 | chat | Scope fails the grammar or names a project absent from the loaded `manifest.json`. | no |
| `turnstile_failed` | 403 | sessions | Turnstile token invalid, expired, already used, or hostname/action mismatch. A missing or empty token fails the body schema first: `400 invalid_request`. | no |
| `origin_not_allowed` | 403 | all POST, preflight | `Origin` header absent or not in `ASKFOLIO_ALLOWED_ORIGINS`. | no |
| `unauthorized` | 401 | chat, job-offer | Bearer token missing, malformed, bad signature, expired, or session revoked or purged. | no |
| `not_found` | 404 | chat, any unknown path | `conversationId` well formed but unknown to this session (expired or purged), or unknown to the state store in use after a switch to or from degraded mode (`docs/05-agent-runtime.md` section 8.5). | no |
| `conversation_limit` | 409 | chat | The conversation already holds `ASKFOLIO_MAX_TURNS_PER_CONVERSATION` turns. | no |
| `payload_too_large` | 413 | all POST | Body, message, pasted text or PDF exceeds its limit. | no |
| `unsupported_media_type` | 415 | all POST | Wrong `Content-Type`, or uploaded file is not a PDF (declared MIME or `%PDF-` signature). | no |
| `document_unreadable` | 422 | job-offer | PDF is encrypted, corrupt, over the page limit, timed out or ran out of memory in extraction, or yields fewer than `ASKFOLIO_JOB_OFFER_MIN_CHARS` characters (typically a scanned image). | no |
| `rate_limited` | 429 | sessions, chat, job-offer | A per-session, per-IP or concurrency quota is reached, or the service is busy with other turns in flight whose budget reservations make the day's spend plus the reservations reach the daily budget while one more turn alone would still fit (`docs/05-agent-runtime.md` section 9.2): temporary, the day stays open. Or the visitor's recorded spend of the day reached their spend ceiling (`ASKFOLIO_VISITOR_DAILY_BUDGET_USD`, section 2.2): the body then carries `limit: "visitor_daily_budget"`, and the refusal lasts until 00:00 UTC for this visitor only. | yes, seconds (5 for the concurrency caps and the reservations; 5 is a retry instruction, not a cause: a quota can have 5 seconds left too; until 00:00 UTC at the visitor's spend ceiling) |
| `budget_exhausted` | 503 | sessions, chat, job-offer | The daily budget is spent: the day's recorded spend plus one turn's reservation (0.05 USD) reached it, so no turn can be admitted and the day is closed; or, in degraded mode, the degraded budget. | yes, seconds until 00:00 UTC |
| `service_unavailable` | 503 | all | No valid snapshot loaded, Turnstile or LLM provider unreachable, a judged answer that could not be validated (the judge failed or was unreachable after its retry, or a rewrite's model call failed: fail closed, the turn ends with this error after its stream opened, D8), turn timeout, shutdown in progress. | optional |
| `internal_error` | 500 | all | Unexpected failure. Logged with a request id; no detail in the body. | no |

The table is the complete error enum of `packages/shared`, identical to the list in `docs/02-architecture.md` section 12; no other code may be used. The `error` object stays exactly `{ code, message }`, and retry timing is carried only by the `Retry-After` header. A `rate_limited` or `budget_exhausted` refusal by admission in the state store (section 2.1) adds, next to `error`, the fields of section 2.2; every other error body (a revoked session's `401`, an unknown conversation's `404`, a full conversation's `409` included) is `{ error: { code, message } }` alone.

Errors detected before a stream opens are plain HTTP responses with `ErrorBody`. Errors after the stream opened are an SSE `error` event followed by `done` (section 8).

### 2.1 Order of checks

Every POST is checked in this order, and the first failure is returned: origin → `Content-Type` → body size (rejected while reading, before parsing) → bearer token (format, MAC, expiry) → body schema → scope → concurrency (in process) → admission in the state store: session not revoked, conversation lookup and turn limit, quotas (session, IP), daily budget closed, the visitor's spend ceiling, the reservations of the turns in flight → (job-offer only) PDF extraction → stream opens. A request rejected before admission consumes no quota and no budget. Once admitted, it has consumed its quota: a later failure, such as a `422 document_unreadable` from PDF extraction, does not give it back, while it spends no budget since no model was called. Admission comes before extraction so that a request that would be refused never makes the service parse a PDF.

The admission steps run as one atomic state store mutation (`docs/05-agent-runtime.md` section 8.2), which checks them in the order above and increments the counters only when all pass. The session record is therefore checked after the body and the scope; a revoked session still yields `401 unauthorized`.

The visitor's spend ceiling (D9) comes after the closed day and before the reservations, so that what a refused visitor is told is true. A day that is closed is closed for everyone: `503 budget_exhausted` says so, whatever the visitor's share, and both end at 00:00 UTC. A visitor at their ceiling on an open day gets `429 rate_limited` until 00:00 UTC with `limit: "visitor_daily_budget"`, never the `Retry-After: 5` of the reservations, which would invite a retry that cannot pass. The quotas stay before both: a visitor stopped by a quota gets that quota's `Retry-After`, even on a closed day or at their ceiling (section 10).

### 2.2 The visitor's share and the service's budget

Two fields tell a client where the visitor and the service stand against the day's limits, never an amount spent (D9).

- `visitorShare`: the visitor's recorded spend of the UTC day over their spend ceiling (`ASKFOLIO_VISITOR_DAILY_BUDGET_USD`), as a whole percentage from 0 to 100. A visitor is the IP hash of the day (`docs/06-security-and-abuse.md` section 9), so the share follows the address, not the session. It is rounded down, and it is 100 exactly when the visitor has reached their ceiling, that is when their next request is refused (the comparison is the money helper of `docs/05-agent-runtime.md` section 9.2): a share of 99 still admits a turn. It never exceeds 100, though the last admitted turn may spend past the ceiling (no reservation per visitor). It is the visitor's share of their own ceiling, not what remains for them: the daily budget can close the day whatever the share.
- `budget`: the service's daily budget in three states, the field of health (section 9). `"exhausted"` when the day is closed; `"near_limit"` when the day's recorded spend reached `BUDGET_NEAR_LIMIT_FRACTION` (75 %) of the budget in use (the degraded allowance in degraded mode); `"ok"` otherwise. The same name carries the same state wherever a client reads it.

Where they travel. Both are optional in the schemas of `packages/shared`, except `budget` in health; the service sends them in every place below.

| Where | `visitorShare` | `budget` |
|---|---|---|
| `GET /v1/health` (section 9) | no: health is anonymous and answered from memory | yes |
| `201` of `POST /v1/sessions` (section 4.1) | yes | yes |
| `done` event of every chat and job-offer turn (section 8.2) | yes | yes |
| Error body of a refusal by admission in the state store: `rate_limited` and `budget_exhausted` from the quotas, the budget or the visitor's ceiling (section 2.1) | yes | yes |

The error body of a refusal at the visitor's ceiling also carries `limit: "visitor_daily_budget"`, with `visitorShare: 100`. A refusal decided before admission (the concurrency caps, the provider's refusal of the key, a Turnstile failure) carries neither field. The share in a `done` event counts the turn it ends, once its spend is recorded (`turns.finish`); when that record failed, it is the share at admission.

```json
{
  "error": { "code": "rate_limited", "message": "Too many requests." },
  "limit": "visitor_daily_budget",
  "visitorShare": 100,
  "budget": "ok"
}
```

## 3. CORS and origin allowlist

`ASKFOLIO_ALLOWED_ORIGINS` is a comma-separated list of exact origins (`scheme://host[:port]`, no path, no trailing slash, no wildcard), for example `https://jane.dev,https://www.jane.dev,http://localhost:5173`.

| Request | Origin allowed | Origin absent or not allowed |
|---|---|---|
| `OPTIONS` on `/v1/sessions`, `/v1/chat`, `/v1/job-offer` | `204` with `Access-Control-Allow-Origin: <origin>`, `Vary: Origin`, `Access-Control-Allow-Methods: POST, OPTIONS`, `Access-Control-Allow-Headers: Authorization, Content-Type`, `Access-Control-Max-Age: 600` | `403 origin_not_allowed`, no CORS headers |
| `POST` on the same paths | Normal response plus `Access-Control-Allow-Origin: <origin>`, `Vary: Origin`, `Access-Control-Expose-Headers: Retry-After` | `403 origin_not_allowed` |
| `GET /v1/health` | `Access-Control-Allow-Origin: *` | same, health is public |

POST endpoints require an `Origin` header that matches the allowlist, even from non-browser clients. This is a speed bump, not an authentication: the session token and Turnstile are the real gate. No endpoint uses cookies, so `Access-Control-Allow-Credentials` is never sent.

## 4. Sessions and the session token

### 4.1 `POST /v1/sessions`

Purpose: exchange a Turnstile token for a session token. Auth: none (Turnstile). Not idempotent: each call consumes a single-use Turnstile token; a retry needs a fresh one.

```ts
type CreateSessionRequest = { turnstileToken: string }; // 1..2048 chars
type CreateSessionResponse = {          // 201 Created
  token: string;                        // opaque, see 4.2
  expiresAt: string;
  limits: {
    messagesPerSession: number;         // ASKFOLIO_SESSION_MAX_MESSAGES
    jobOffersPerSession: number;        // ASKFOLIO_RATE_JOB_OFFER_PER_SESSION
    maxMessageChars: number;            // ASKFOLIO_MAX_MESSAGE_CHARS
    maxTurnsPerConversation: number;    // ASKFOLIO_MAX_TURNS_PER_CONVERSATION
    jobOfferMaxPdfBytes: number;        // ASKFOLIO_PDF_MAX_BYTES
    jobOfferMaxPdfPages: number;        // ASKFOLIO_PDF_MAX_PAGES
    jobOfferMaxTextChars: number;       // ASKFOLIO_JOB_OFFER_MAX_CHARS
    jobOfferMinTextChars: number;       // ASKFOLIO_JOB_OFFER_MIN_CHARS
  };
  visitorShare?: VisitorShare;          // section 2.2
  budget?: Budget;                      // section 2.2
};
```

```json
{ "turnstileToken": "0.zrSnRHO7h0HwSjSCU8oyzbjEtD8p…" }
```

```json
{
  "token": "af1.eyJ2IjoxLCJzaWQiOiJxWDNmLi4uIiwiaWF0IjoxNzYwOTc1MjAwLCJleHAiOjE3NjA5ODI0MDB9.Hq1c…",
  "expiresAt": "2026-10-20T17:20:00Z",
  "limits": {
    "messagesPerSession": 120, "jobOffersPerSession": 5, "maxMessageChars": 4000,
    "maxTurnsPerConversation": 40, "jobOfferMaxPdfBytes": 5242880, "jobOfferMaxPdfPages": 20,
    "jobOfferMaxTextChars": 30000, "jobOfferMinTextChars": 200
  },
  "visitorShare": 0,
  "budget": "ok"
}
```

Errors: `origin_not_allowed`, `unsupported_media_type`, `payload_too_large`, `invalid_request`, `turnstile_failed`, `rate_limited` (more than `ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR` sessions from this IP in the current UTC hour; the visitor's spend ceiling of the day is reached, with `limit: "visitor_daily_budget"`, since a session could serve them no turn; or, with `Retry-After: 5`, the turns in flight hold what remains of the day's budget), `budget_exhausted` (the day is closed, no turn of a new session could run: no point creating a session the service cannot serve), `service_unavailable` (Turnstile unreachable: fail closed).

### 4.2 Token format

The token is a compact HMAC token, which needs no JWT library.

```
token   = "af1." payload "." mac
payload = base64url(JSON.stringify({ v: 1, sid, iat, exp }))   // no padding
mac     = base64url(HMAC-SHA256(key = ASKFOLIO_SESSION_SECRET, data = "af1." + payload))
```

| Claim | Type | Meaning |
|---|---|---|
| `v` | `1` | Token format version. |
| `sid` | string | Session id: 16 random bytes, base64url. Key of the session record in the state store. |
| `iat` | integer | Issued at, seconds since epoch. |
| `exp` | integer | `iat + ASKFOLIO_SESSION_TTL_SECONDS`. Fixed, not sliding. |

Rules:

- The token is opaque to clients. It carries no IP, no origin and no quota; those live in the session record of the state store (created at, expires at, IP hash, counters, revoked flag).
- Verification: split on `.`, reject anything other than three parts or longer than 256 characters, recompute the MAC and compare in constant time, parse the payload as a strict object (exactly the four claims of the table, `exp` after `iat`; any other field fails), check `v`, check `exp > now`; then, during admission, reject if the session record is revoked. Any failure is `401 unauthorized` with the same message, so failures are indistinguishable.
- A token that passes the MAC and expiry checks but whose `sid` has no record in the state store in use gets a record created on first use (created and expiry times from `iat` and `exp`, IP hash of the current request, counters at zero). This keeps sessions working across a switch to or from degraded mode (`docs/05-agent-runtime.md` section 8.5); only a MAC made with `ASKFOLIO_SESSION_SECRET` can name a session, so no unissued session can be created this way.
- `ASKFOLIO_SESSION_SECRET` must be at least 32 characters (`docs/10-configuration-reference.md`); the service refuses to start otherwise. Rotating it invalidates every session; clients recover by creating a new one.
- Session records are purged 24 hours after `exp`; their conversations are deleted once the session has expired, or earlier after 24 hours without activity (`docs/05-agent-runtime.md` section 8.4).
- The token is sent as `Authorization: Bearer <token>`.
- Client storage (D13). The widget keeps the token in memory only, in a private field of the element's instance, and writes it to no storage: a page load starts a new session, with a new Turnstile check, and the conversation is not continued. A headless client may keep the token, its expiry, the limits, the conversation id and its scope in `sessionStorage`, with memory as the fallback when the storage is unavailable or refuses a write: a page load of the same site in the same tab then continues the session and the conversation, until the tab is closed or the token expires. No client keeps them in `localStorage` or in cookies: with a storage shared between tabs, two tabs would share one session, and a session has one open stream by default (`ASKFOLIO_MAX_STREAMS_PER_SESSION`).

### 4.3 Turnstile verification

1. The client loads `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit` (the widget does so on first open), renders the challenge with the site key returned by `GET /v1/health`, and receives a token in its callback.
2. It sends the token to `POST /v1/sessions`.
3. The service calls Cloudflare Siteverify: `POST https://challenges.cloudflare.com/turnstile/v0/siteverify` with `secret = ASKFOLIO_TURNSTILE_SECRET`, `response = <token>`, `remoteip = <client IP>` and an `idempotency_key` (a UUID, reused only for the single retry on a network error). Timeout 5 s.
4. The session is created only if the response has `success: true`, and, unless test keys are configured, `hostname` equals the host of one of the allowed origins and `action` (when present) equals `askfolio_session`. Otherwise `403 turnstile_failed`.

Tokens are valid for 300 seconds and can be verified once; a replay fails with Cloudflare error code `timeout-or-duplicate`. Tokens are at most 2048 characters.

Development uses Cloudflare's documented test keys: site key `1x00000000000000000000AA` (always passes, visible) or `2x00000000000000000000AB` (always fails), secret `1x0000000000000000000000000000000AA` (always passes) or `2x0000000000000000000000000000000AA` (always fails). Test secrets accept only the dummy token `XXXX.DUMMY.TOKEN.XXXX`, and production secrets reject it, so test site keys and test secrets must be used together. The site key is configured with `ASKFOLIO_TURNSTILE_SITE_KEY` and the secret with `ASKFOLIO_TURNSTILE_SECRET`. In development they default to the always-pass test keys `1x00000000000000000000AA` and `1x0000000000000000000000000000000AA`; production has no default: the service refuses to start when either is missing or is a test key (`docs/10-configuration-reference.md` section 7). The service logs a startup warning when a test key is configured.

## 5. Conversation model

Conversations are stored server side, in the state store, keyed by `conversationId`, owned by one session and one scope (`docs/02-architecture.md` section 3.2). They survive service restarts and deploys. The client sends only the new message.

- The first `POST /v1/chat` omits `conversationId`. The service generates one and returns it in the `done` event of that turn.
- A conversation has a fixed scope, set by its first turn. A later request whose `scope` differs from it is `400 invalid_request`; the widget starts a new conversation when the scope changes.
- A turn is one visitor message plus the answer delivered to the visitor. The service stores the normalised message and the delivered text (the validated answer, or the fixed refusal). Tool calls and tool results are not kept between turns; the agent re-reads what it needs (details in `docs/05-agent-runtime.md`).
- A turn is saved only when its `message` event was fully sent. A turn that ends in `error` before `message` is sent, or whose connection drops before it, is not saved, and the conversation is unchanged (section 8.3 gives the one case of an `error` after `message`). The turn is saved after `message` is sent and before `done`, when the end-of-turn write succeeds, so a connection that drops between the two leaves it saved. `done.conversationId` is present only when the turn was saved, so a failed first turn creates no conversation.
- A conversation holds at most `ASKFOLIO_MAX_TURNS_PER_CONVERSATION` turns; the next request gets `409 conversation_limit`.
- Conversations are deleted by the hourly retention once their session has expired, or after 24 hours without activity (`docs/05-agent-runtime.md` section 8.4). They are working state, separate from the question log.
- Job-offer analyses are single-shot and never part of a conversation.

## 6. `POST /v1/chat`

Purpose: run one agent turn in a scope and stream the answer. Auth: `Authorization: Bearer <token>`. `Content-Type: application/json`.

```ts
type ChatRequest = {
  conversationId?: ConversationId; // omit to start a conversation
  scope: Scope;
  message: string;                 // 1..ASKFOLIO_MAX_MESSAGE_CHARS after normalisation
};
```

```json
{ "conversationId": "c_Q2k1bWdQbUZ0dTlXcmNKZg", "scope": "project:askfolio", "message": "How does the widget handle a dropped stream?" }
```

Success: `200` with an SSE stream (section 8). Pre-stream errors: `origin_not_allowed`, `unsupported_media_type`, `payload_too_large` (body over `ASKFOLIO_MAX_JSON_BODY_BYTES` or message over `ASKFOLIO_MAX_MESSAGE_CHARS`), `unauthorized`, `invalid_request`, `invalid_scope`, `not_found`, `conversation_limit`, `rate_limited`, `budget_exhausted`, `service_unavailable`. In-stream errors: `service_unavailable`, `internal_error`.

Every accepted request counts one message against the session and IP quotas, whether or not it completes.

## 7. `POST /v1/job-offer`

Purpose: analyse a job offer against the profile and projects. Scope is always `all` and is not sent. Auth: Bearer token. Flow and report schema: `docs/09-job-offer-analysis.md`.

Two request forms:

**Pasted text**, `Content-Type: application/json`, body at most `ASKFOLIO_JOB_OFFER_MAX_BODY_BYTES`:

```ts
type JobOfferTextRequest = { text: string }; // ASKFOLIO_JOB_OFFER_MIN_CHARS..ASKFOLIO_JOB_OFFER_MAX_CHARS
```

```json
{ "text": "Senior Backend Engineer (TypeScript)\nParis or remote…\nRequirements: 5+ years of Node.js…" }
```

**PDF upload**, `Content-Type: multipart/form-data`:

| Part | Required | Constraints |
|---|---|---|
| `file` | yes | Exactly one part, declared `Content-Type: application/pdf`, `%PDF-` in the first 1024 bytes, size ≤ `ASKFOLIO_PDF_MAX_BYTES`, pages ≤ `ASKFOLIO_PDF_MAX_PAGES`, not encrypted. |

Any other part, a second file, or a total body larger than `ASKFOLIO_PDF_MAX_BYTES + 65536` bytes is rejected (`400 invalid_request` or `413 payload_too_large`). The multipart parser is configured to keep the file in memory only and never write temporary files.

```http
POST /v1/job-offer HTTP/1.1
Authorization: Bearer af1.eyJ2Ijox…
Content-Type: multipart/form-data; boundary=----askfolio7MA4YWxk

------askfolio7MA4YWxk
Content-Disposition: form-data; name="file"; filename="offer.pdf"
Content-Type: application/pdf

%PDF-1.7 …binary…
------askfolio7MA4YWxk--
```

Pasted text over `ASKFOLIO_JOB_OFFER_MAX_CHARS` is `413 payload_too_large`; extracted PDF text over `ASKFOLIO_PDF_MAX_CHARS` is truncated, and the report says so. PDF extraction runs before the stream opens (bounded by `ASKFOLIO_PDF_TIMEOUT_MS`, far below the 125 s first-byte limit of Cloudflare proxies), so extraction failures are plain HTTP errors.

Pre-stream errors: `origin_not_allowed`, `unsupported_media_type`, `payload_too_large`, `unauthorized`, `invalid_request`, `document_unreadable`, `rate_limited` (session or IP job-offer quota, or concurrency), `budget_exhausted`, `service_unavailable`. In-stream errors: `service_unavailable`, `internal_error`. Success: `200` SSE stream ending with `result` (section 8.4).

## 8. Server-Sent Events protocol

### 8.1 Transport

- Response headers, sent immediately when the stream opens, before any agent work: `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`, plus CORS headers. No compression.
- The first bytes are the comment line `: open` followed by a blank line, flushed at once, so proxies see a first byte without delay.
- A keepalive comment `: keepalive` is written every 15 seconds while the stream is open.
- Framing: each event is `event: <name>\ndata: <JSON on one line>\n\n`. No `id:` and no `retry:` fields.
- Clients read the stream with `fetch` and a `ReadableStream` reader, because `EventSource` cannot send a POST body or an `Authorization` header.
- **No reconnection.** A dropped stream ends the turn. The server aborts the upstream LLM and judge calls as soon as it detects the disconnect, records the spend already incurred, and saves nothing to the conversation, unless the `message` event was already sent (section 5). The client must not retry automatically.

### 8.2 Event payloads

```ts
type ProgressEvent = {          // event: progress
  stage: "exploring" | "writing" | "verifying";
  tool?: string;                // stage "exploring": "list_files" | "search_files" | "read_file"
  path?: string;                // stage "exploring": virtual path argument of the tool call; never a search query
};
type DeltaEvent = { text: string };   // event: delta, streamed answers only, append in order
type MessageEvent = {                 // event: message
  text: string;                       // complete final markdown; authoritative
  mode: "streamed" | "buffered";
  validation: "not_required" | "passed" | "rewritten" | "refused";
};
type SourcesEvent = {                 // event: sources
  files: Array<{
    path: string;                     // virtual path in the scope view
    kind: "profile" | "index" | "card" | "file";
    projectId?: string;               // absent for profile and index
    tier?: Tier;                      // absent for profile and index
  }>;                                 // deduplicated, read order, at most 50 entries
};
type ResultEvent = { report: JobOfferReport }; // event: result, job-offer only; schema in docs/09
type ErrorEvent = ErrorBody["error"];          // event: error
type DoneEvent = {                             // event: done, always last
  turnId: TurnId;
  conversationId?: ConversationId;             // chat only, present iff the turn was saved
  status: "ok" | "refused" | "error";
  visitorShare?: VisitorShare;                 // section 2.2
  budget?: Budget;                             // section 2.2
};
```

Stages: `exploring` is sent once per tool call (with `tool` and `path`), and also, without `tool` or `path`, while a job offer's requirements are being extracted; `writing` when the final answer or report is being produced in buffered mode; `verifying` before each pre-check and judge round, repeated after each rewrite. This is the only definition of the payload; other documents refer to it.

Sources list names only, for every tier: no line numbers, no excerpts. A file is listed when it was read with `read_file`, and the scope block's file (`profile/PROFILE.md`, the project's `CARD.md`, or `index.md`) is listed first unless the delivered text is a refusal; directories listed and search hits that were not read are not sources. `path` in progress events follows the same rule as sources: a path is a name, not content.

### 8.3 Ordering rules

| Turn kind | Sequence |
|---|---|
| Chat, streamed (judge does not apply) | (`progress` \| `delta`)* in arrival order, with at least one `delta`: `exploring` progress may appear between deltas when the model calls tools between text chunks → `message` → `sources` → `done` |
| Chat, buffered (judge applies) | `progress`+ (`exploring`*, `writing`, `verifying`, then one more `verifying` per rewrite) → `message` → `sources` → `done` |
| Chat, switched to buffered mid-turn (a tool call touched a private project's files after deltas were sent) | streamed prefix as above → `progress`+ only (`exploring`*, `writing`, `verifying`…) → `message` (`mode: "buffered"`) → `sources` → `done` |
| Refusal after rewrite attempts exhausted (the last candidate still rejected) | as buffered, `message.validation = "refused"`, `done.status = "refused"` |
| Validation that cannot conclude (the judge failed after its retry or is not configured, or a rewrite's model call failed), chat or job offer | as buffered, or as switched to buffered mid-turn (streamed prefix, then `progress`+), or as job offer, up to the last `verifying` → `error` (`service_unavailable`) → `done` (`status: "error"`); no `message`, no `result`, no `sources`, and the turn is not saved (D8). A streamed prefix stays on the visitor's screen but is not a saved answer: the rest was withheld |
| Job offer | `progress`+ (`exploring` without tool, `exploring`* per tool call, `writing`, `verifying`* when the judge applies) → `result` → `sources` → `done` |
| Job offer refused (rewrite attempts exhausted, the last report still rejected) | as job offer, but `message` (fixed refusal, `validation: "refused"`) replaces `result`; a refused analysis is never sent as `result` |
| Any failure after the stream opened | any prefix of the above → `error` → `done` (`status: "error"`); the turn is not saved when the error comes before `message`, and deltas sent before the error (a public prefix, or a streamed turn whose provider failed) are not a saved answer, though the client may keep them on screen; when the stream's own time limit ends it after `message` was sent, the turn may already be saved |

Invariants (streaming policy of `docs/02-architecture.md` section 8): in a `project:<id>` scope whose project is `private`, the turn is buffered from the start; in every other scope deltas stream as they arrive until a tool call touches a private project's files, after which no `delta` is sent and only `progress` events precede the final `message`. In streamed mode, `progress` events may appear between deltas; the client shows them as a transient status line and keeps the text. `message.text` is authoritative and the client replaces its rendered text with it; in streamed mode it equals the concatenation of all `delta.text` values; `done` is always the last event and is followed by the end of the response body; a turn's hard deadline is `ASKFOLIO_TURN_TIMEOUT_MS` for chat and `ASKFOLIO_JOB_OFFER_TIMEOUT_MS` for job offers, after which the stream ends with `error` `service_unavailable`.

### 8.4 Example transcripts

Keepalive comments are omitted after the first one. Request headers other than the body are omitted.

**Public scope, streamed.**

```text
POST /v1/chat
{"scope":"project:askfolio","message":"How does the widget read the stream?"}

HTTP/1.1 200 OK
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache, no-transform
X-Accel-Buffering: no
Access-Control-Allow-Origin: https://jane.dev

: open

event: progress
data: {"stage":"exploring","tool":"search_files","path":"projects/askfolio/files/packages/widget"}

event: progress
data: {"stage":"exploring","tool":"read_file","path":"projects/askfolio/files/packages/widget/src/stream.ts"}

event: delta
data: {"text":"The widget uses `fetch` and reads the body with a stream reader"}

event: progress
data: {"stage":"exploring","tool":"search_files","path":"projects/askfolio/files/packages/widget/src"}

event: delta
data: {"text":", splitting events on blank lines (`stream.ts`, `readEvents`)."}

event: message
data: {"text":"The widget uses `fetch` and reads the body with a stream reader, splitting events on blank lines (`stream.ts`, `readEvents`).","mode":"streamed","validation":"not_required"}

event: sources
data: {"files":[{"path":"projects/askfolio/CARD.md","kind":"card","projectId":"askfolio","tier":"public"},{"path":"projects/askfolio/files/packages/widget/src/stream.ts","kind":"file","projectId":"askfolio","tier":"public"}]}

event: done
data: {"turnId":"t_b3JpZ2luYWxUdXJuSWQwMQ","conversationId":"c_Q2k1bWdQbUZ0dTlXcmNKZg","status":"ok","visitorShare":3,"budget":"ok"}
```

**Private scope, buffered.**

```text
POST /v1/chat
{"scope":"project:billing-engine","message":"How are invoices retried when the bank API fails?"}

: open

event: progress
data: {"stage":"exploring","tool":"search_files","path":"projects/billing-engine/files"}

event: progress
data: {"stage":"exploring","tool":"read_file","path":"projects/billing-engine/files/src/retry/policy.ts"}

event: progress
data: {"stage":"writing"}

event: progress
data: {"stage":"verifying"}

event: message
data: {"text":"Failed bank calls go to a retry queue with exponential backoff, capped at five attempts; after that the invoice is flagged for manual review.","mode":"buffered","validation":"passed"}

event: sources
data: {"files":[{"path":"projects/billing-engine/CARD.md","kind":"card","projectId":"billing-engine","tier":"private"},{"path":"projects/billing-engine/files/src/retry/policy.ts","kind":"file","projectId":"billing-engine","tier":"private"}]}

event: done
data: {"turnId":"t_cHJpdmF0ZVR1cm5JZDAwMg","conversationId":"c_cHJpdmF0ZUNvbnZJZDAxMg","status":"ok","visitorShare":12,"budget":"ok"}
```

**Rejected, then rewritten.**

```text
POST /v1/chat
{"conversationId":"c_cHJpdmF0ZUNvbnZJZDAxMg","scope":"project:billing-engine","message":"Show me the backoff function."}

: open

event: progress
data: {"stage":"exploring","tool":"read_file","path":"projects/billing-engine/files/src/retry/policy.ts"}

event: progress
data: {"stage":"writing"}

event: progress
data: {"stage":"verifying"}

event: progress
data: {"stage":"verifying"}

event: message
data: {"text":"I can't share code from this private project, but I can describe it: the delay doubles after each failure, with random jitter, and stops growing at a configured ceiling.","mode":"buffered","validation":"rewritten"}

event: sources
data: {"files":[{"path":"projects/billing-engine/CARD.md","kind":"card","projectId":"billing-engine","tier":"private"},{"path":"projects/billing-engine/files/src/retry/policy.ts","kind":"file","projectId":"billing-engine","tier":"private"}]}

event: done
data: {"turnId":"t_cmV3cml0dGVuVHVybjAwMw","conversationId":"c_cHJpdmF0ZUNvbnZJZDAxMg","status":"ok","visitorShare":57,"budget":"near_limit"}
```

**Budget exhausted** (pre-stream, no SSE).

```text
POST /v1/chat
{"conversationId":"c_Q2k1bWdQbUZ0dTlXcmNKZg","scope":"all","message":"Which project uses Rust?"}

HTTP/1.1 503 Service Unavailable
Content-Type: application/json; charset=utf-8
Retry-After: 28440
Access-Control-Allow-Origin: https://jane.dev
Access-Control-Expose-Headers: Retry-After

{"error":{"code":"budget_exhausted","message":"The daily budget is exhausted. Service resumes at 00:00 UTC."},"visitorShare":40,"budget":"exhausted"}
```

**The visitor's spend ceiling reached** (pre-stream, no SSE; the day stays open for other visitors).

```text
POST /v1/chat
{"conversationId":"c_cHJpdmF0ZUNvbnZJZDAxMg","scope":"project:billing-engine","message":"And the invoice numbering?"}

HTTP/1.1 429 Too Many Requests
Content-Type: application/json; charset=utf-8
Retry-After: 28440
Access-Control-Allow-Origin: https://jane.dev
Access-Control-Expose-Headers: Retry-After

{"error":{"code":"rate_limited","message":"Too many requests."},"limit":"visitor_daily_budget","visitorShare":100,"budget":"ok"}
```

**Job-offer analysis** (report abbreviated; full schema in `docs/09-job-offer-analysis.md`).

```text
POST /v1/job-offer   (multipart, file=offer.pdf)

: open

event: progress
data: {"stage":"exploring"}

event: progress
data: {"stage":"exploring","tool":"read_file","path":"profile/PROFILE.md"}

event: progress
data: {"stage":"exploring","tool":"search_files","path":"projects"}

event: progress
data: {"stage":"writing"}

event: progress
data: {"stage":"verifying"}

event: result
data: {"report":{"formatVersion":1,"language":"en","summary":"Backend role centred on Node.js services and PostgreSQL…","requirements":[{"requirement":"5+ years of Node.js","importance":"must","match":"strong","evidence":[{"projectId":"profile","description":"Six years of Node.js work described in the profile."}]}],"gaps":["No evidence of Kubernetes operations."],"questionsForCandidate":["Have you operated Kubernetes in production?"],"disclaimer":"This analysis was generated by an AI assistant…","input":{"kind":"pdf","characters":4812,"pages":2,"truncated":false}}}

event: sources
data: {"files":[{"path":"index.md","kind":"index"},{"path":"profile/PROFILE.md","kind":"profile"},{"path":"projects/billing-engine/CARD.md","kind":"card","projectId":"billing-engine","tier":"private"}]}

event: done
data: {"turnId":"t_am9iT2ZmZXJUdXJuSWQwNA","status":"ok","visitorShare":21,"budget":"ok"}
```

## 9. `GET /v1/health`

Purpose: let the widget decide whether to show itself, and give operators a liveness check. Public: no auth, no origin check, `Access-Control-Allow-Origin: *`, `Cache-Control: no-store`. Served from memory (no state store call, no LLM call): the budget state is the last one the service saw, refreshed by every admission and end-of-turn mutation. Always `200` while the process can answer; availability is in the body.

```ts
type HealthResponse = {
  version: string;                              // @askfolio/service package version
  snapshot: null | {                            // null: no valid snapshot loaded
    version: string;                            // manifest builtAt as YYYYMMDDTHHMMSSZ, e.g. 20261020T151200Z
    formatVersion: number;
  };
  budget: Budget;                               // section 2.2, three states; state only, never amounts
  state: "ok" | "degraded";                     // degraded: answering from the in-memory state store
  turnstileSiteKey: string;                     // ASKFOLIO_TURNSTILE_SITE_KEY
};
```

```json
{
  "version": "1.0.0",
  "snapshot": { "version": "20261020T151200Z", "formatVersion": 1 },
  "budget": "ok",
  "state": "ok",
  "turnstileSiteKey": "0x4AAAAAAAxxxxxxxxxxxxxx"
}
```

The service is available to visitors unless `budget` is `"exhausted"` or `snapshot` is `null`. `budget` is `"exhausted"` only when the day is closed: the recorded spend leaves no room for one more turn (the day's spend plus 0.05 USD reached the daily budget, or the kill switch tripped), or the provider refused the key (`docs/05-agent-runtime.md` sections 9.2 and 9.3); the reservations of other turns in flight never make it `"exhausted"`, they only refuse a request for a few seconds (`429 rate_limited`). An exhausted budget lasts until the next 00:00 UTC. `budget` is `"near_limit"` from 75 % of the budget in use (section 2.2): the service is still available, and a client shows it as a warning, never as unavailability. A `budget` value a client does not know is read as `"ok"` (section 1). `state` does not affect availability: `"degraded"` means the remote state store is unreachable and the service answers from memory under the degraded budget (`docs/05-agent-runtime.md` section 8.5); `"ok"` also covers a development service configured without a remote store. Clients other than monitoring ignore it. `state` is a required field of the `/v1` contract. Health returns the Turnstile site key so that the integrator configures only `service-url` (`docs/02-architecture.md` section 3.2), and it reports the budget state, never amounts spent.

## 10. Limits

Every limit has a default in `packages/shared` and an environment override. Session and IP quota rationale belongs to `docs/06-security-and-abuse.md`; the reference table belongs to `docs/10-configuration-reference.md`.

| Variable | Default | Applies to | Error when exceeded |
|---|---|---|---|
| `ASKFOLIO_MAX_JSON_BODY_BYTES` | `65536` | sessions, chat body | `413 payload_too_large` |
| `ASKFOLIO_MAX_MESSAGE_CHARS` | `4000` | chat `message` | `413 payload_too_large` |
| `ASKFOLIO_MAX_TURNS_PER_CONVERSATION` | `40` | chat | `409 conversation_limit` |
| `ASKFOLIO_SESSION_TTL_SECONDS` | `7200` | session token | `401 unauthorized` after expiry |
| `ASKFOLIO_SESSION_MAX_MESSAGES` | `120` | chat, per session, whole lifetime | `429 rate_limited` |
| `ASKFOLIO_RATE_SESSION_PER_HOUR` | `60` | chat, per session, UTC hour | `429 rate_limited` |
| `ASKFOLIO_RATE_JOB_OFFER_PER_SESSION` | `5` | job-offer, per session | `429 rate_limited` |
| `ASKFOLIO_MAX_STREAMS_PER_SESSION` | `1` | open streams per session (chat and job-offer together) | `429 rate_limited`, `Retry-After: 5` |
| `ASKFOLIO_MAX_CONCURRENT_STREAMS` | `8` | open streams, whole service | `429 rate_limited`, `Retry-After: 5` |
| `ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR` | `20` | sessions, per IP, UTC hour | `429 rate_limited` |
| `ASKFOLIO_RATE_IP_PER_HOUR` | `120` | chat, per IP, UTC hour | `429 rate_limited` |
| `ASKFOLIO_RATE_IP_PER_DAY` | `400` | chat, per IP, UTC day | `429 rate_limited` |
| `ASKFOLIO_RATE_JOB_OFFER_IP_PER_DAY` | `20` | job-offer, per IP, UTC day | `429 rate_limited` |
| `ASKFOLIO_DAILY_BUDGET_USD` | `4.00` | sessions, chat, job-offer | `503 budget_exhausted` once the recorded spend plus one turn's reservation reaches it; `429 rate_limited`, `Retry-After: 5`, while one turn alone would fit and the reservations of other turns in flight make the sum reach it |
| `ASKFOLIO_VISITOR_DAILY_BUDGET_USD` | `1.00` | sessions, chat, job-offer, per visitor (IP hash), UTC day | `429 rate_limited` with `limit: "visitor_daily_budget"` and `Retry-After` until 00:00 UTC, once the visitor's recorded spend of the day reaches it (no reservation) |
| `ASKFOLIO_JOB_OFFER_MAX_BODY_BYTES` | `131072` | job-offer JSON body | `413 payload_too_large` |
| `ASKFOLIO_JOB_OFFER_MAX_CHARS` | `30000` | pasted text | `413 payload_too_large` |
| `ASKFOLIO_PDF_MAX_CHARS` | `30000` | extracted text | truncated, `input.truncated: true` |
| `ASKFOLIO_JOB_OFFER_MIN_CHARS` | `200` | pasted or extracted text | `400 invalid_request` / `422 document_unreadable` |
| `ASKFOLIO_PDF_MAX_BYTES` | `5242880` | PDF file | `413 payload_too_large` |
| `ASKFOLIO_PDF_MAX_PAGES` | `20` | PDF pages | `422 document_unreadable` |
| `ASKFOLIO_PDF_TIMEOUT_MS` | `10000` | extraction | `422 document_unreadable` |
| `ASKFOLIO_PDF_MAX_MEMORY_MB` | `128` | extraction | `422 document_unreadable` |
| `ASKFOLIO_TURN_TIMEOUT_MS` | `300000` | chat turn | SSE `error` `service_unavailable` |
| `ASKFOLIO_JOB_OFFER_TIMEOUT_MS` | `150000` | job-offer turn | SSE `error` `service_unavailable` |

`429` responses carry `Retry-After` with the seconds until the exhausted counter frees a slot (for a session quota, the seconds until the session expires; for the visitor's spend ceiling, the seconds until 00:00 UTC); a refusal by the concurrency caps or by the reservations of the turns in flight carries 5 seconds (`CONCURRENCY_RETRY_AFTER_SECONDS`, `RESERVATION_RETRY_AFTER_SECONDS`), since a turn finishing frees both. The value tells the client when to retry, not why it was refused: a full concurrency slot gives the same response with plenty of budget, a quota can have exactly 5 seconds left, and since concurrency and quotas are checked before the budget (section 2.1), a visitor stopped by them gets `429` even on a closed day. The daily budget is checked when a request is accepted; an accepted turn runs to completion within its per-turn bounds, so the overshoot of a day is bounded by the cost of the turns in flight.

## 11. Idempotency and timeouts

| Endpoint | Idempotent | Client retry policy | Server deadline |
|---|---|---|---|
| `GET /v1/health` | yes | free; widget times out after 5 s | answers from memory |
| `POST /v1/sessions` | no (consumes the Turnstile token) | only with a new Turnstile token | Siteverify timeout 5 s, one retry with the same `idempotency_key` |
| `POST /v1/chat` | no | none automatic; on `401`, create a session, then resend the request once without `conversationId`; on `404 not_found` for a conversation, resend it once without `conversationId` | `ASKFOLIO_TURN_TIMEOUT_MS` |
| `POST /v1/job-offer` | no | none automatic; on `401`, create a session, then resend the same request once (a job offer has no conversation) | extraction `ASKFOLIO_PDF_TIMEOUT_MS`, then `ASKFOLIO_JOB_OFFER_TIMEOUT_MS` |

A conversation belongs to the session that created it (section 5), so a resend after `401` with the old `conversationId` would get `404 not_found`: the resend starts a new conversation, and the visitor is told that the earlier one is not continued (the widget shows `conversation.expired`, `docs/08-widget.md` section 5). Each request is resent at most once.

Clients should treat a stream that delivers no bytes, keepalives included, for 45 seconds as dropped. On shutdown (`SIGTERM`), the service stops accepting POSTs with `503 service_unavailable` and lets open streams finish within the platform kill timeout.
