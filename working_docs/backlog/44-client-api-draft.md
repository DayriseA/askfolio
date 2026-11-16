# 44 — Headless client: API draft

Design proposal for the owner's review, task 44, option B (decision 1 of 2026-11-16). It fixes the surface integrators program against and the plan for extracting it. It is not a specification: once approved, its substance goes to `docs/14-headless-client.md` and to the code.

Tags: **[checked]** means the statement about existing code was verified by reading the code, or by running something where it says so. **[assumed]** means it was not verified.

Two files are added to the built output: `askfolio-client.js` (the client) and `askfolio-markdown.js` (safe Markdown rendering), each with a `.d.ts` next to it.

---

## 1. The API

### 1.1 `askfolio-client.d.ts`

This is the declaration file as it will ship, comments included. It is self-contained: it imports nothing, so an integrator copies it next to the `.js` file and gets types (section 5.3).

```ts
// ─── Basics ──────────────────────────────────────────────────────────────────

/**
 * What the assistant answers about: the owner's profile, everything, or one project
 * (`project:<id>`, id matching /^[a-z0-9][a-z0-9-]{0,63}$/). A conversation keeps one scope:
 * sending in another scope starts a new conversation.
 */
export type Scope = "profile" | "all" | `project:${string}`;

/**
 * What every operation resolves to. The client never throws and none of its promises
 * rejects, so a failure cannot break the page (rule 1). Branch on `ok`, then on `error.kind`.
 */
export type Result<T> = { ok: true; value: T } | { ok: false; error: AskfolioError };

/** The service's error codes (docs/03 §2). Map them to your own text; never show the service's `message`. */
export type ErrorCode =
  | "invalid_request" | "invalid_scope" | "turnstile_failed" | "origin_not_allowed"
  | "unauthorized" | "not_found" | "conversation_limit" | "payload_too_large"
  | "unsupported_media_type" | "document_unreadable" | "rate_limited"
  | "budget_exhausted" | "service_unavailable" | "internal_error";

/** Why a client-side check refused an input. Nothing was sent. */
export type InputCode =
  | "invalid_scope"          // the scope does not match the grammar; `limit` is null
  | "message_empty"          // nothing left after normalisation; `limit` is null
  | "message_too_long"       // `limit` is `limits.maxMessageChars`
  | "offer_text_too_short"   // `limit` is `limits.jobOfferMinTextChars` (an empty text too)
  | "offer_text_too_long"    // `limit` is `limits.jobOfferMaxTextChars`
  | "offer_pdf_type"         // not declared as a PDF, or no `%PDF-` in its first 1024 bytes; `limit` is null
  | "offer_pdf_too_large";   // `limit` is `limits.jobOfferMaxPdfBytes`

/** A refused input: the code, and the limit it broke when there is one. */
export type InputError = { kind: "input"; code: InputCode; limit: number | null };

/**
 * Why an operation failed. Each kind tells the page what it can do:
 *
 * - `http`: the service refused the request before any answer streamed. `retryAfter`, in
 *   seconds, comes from `Retry-After` and is set on `rate_limited` and `budget_exhausted`.
 *   `rate_limited` merges three causes (concurrency, session quota, IP quota) that the contract
 *   does not tell apart; only `retryAfter` differs. `unauthorized` and `not_found` reach the
 *   page only when the one automatic resend did not fix them. `origin_not_allowed` reaches
 *   the page only outside a browser: in a browser it is a `network` failure, see below.
 * - `stream`: the stream had opened, then the service sent an `error` event (`code` is
 *   `service_unavailable` when the turn passed its deadline or the model provider failed, else
 *   `internal_error`). The turn was not saved: the conversation does not contain it. A judge
 *   that fails or cannot be reached is not an error: the turn completes with a refusal
 *   (`validation: "refused"`).
 * - `network`: no HTTP answer the page may read: offline, DNS, the service unreachable, a
 *   Content Security Policy blocking `connect-src`, or a CORS refusal. A site origin missing
 *   from the service's ASKFOLIO_ALLOWED_ORIGINS shows up here, because the service refuses
 *   the preflight without CORS headers and the browser hides its answer. Health uses no
 *   preflight: if `health()` says available but `connect()` fails with `network`, check the
 *   allowed origins first.
 * - `dropped`: the stream ended before its last event: silent for 45 seconds (keepalives
 *   included), closed early, or carrying an event the client cannot read (for example a
 *   job-offer report without `disclaimer`, which the client refuses, rule 13). Its quota is
 *   spent. A chat turn dropped before its final text arrived (no `onText` call with
 *   `final: true`) was not saved. One dropped after the final text may have been saved: the
 *   service saves the turn once the final text is sent, just before the stream's last event,
 *   so the conversation may already contain the exchange, and the page should keep the final
 *   text it showed. Never resend automatically; let the visitor decide.
 * - `turnstile`: no session, because of Turnstile: the script did not load (`script`: network
 *   or CSP), the challenge failed or expired (`challenge`), no container was available
 *   (`container`), or the service refused the token (`rejected`, a `403 turnstile_failed`).
 *   The next `connect()` (or send) resets the challenge and tries again.
 * - `unavailable`: a session was needed, and health says the service cannot serve. Nothing
 *   else was sent. Hide or disable the chat (rule 1).
 * - `input`: a client-side check refused the input; nothing was sent.
 * - `busy`: another turn (message or job offer) is in flight on this client; nothing was sent.
 * - `aborted`: `stop()` or `destroy()` ended the operation.
 */
export type AskfolioError =
  | { kind: "http"; code: ErrorCode; status: number; retryAfter: number | null }
  | { kind: "stream"; code: ErrorCode }
  | { kind: "network" }
  | { kind: "dropped"; reason: "stalled" | "closed" | "invalid_event" }
  | { kind: "turnstile"; reason: "script" | "challenge" | "container" | "rejected" }
  | { kind: "unavailable"; status: "unavailable" | "budget_exhausted" }
  | InputError
  | { kind: "busy" }
  | { kind: "aborted" };

// ─── Health ──────────────────────────────────────────────────────────────────

/** What the page should do with its chat interface: show it, or hide or disable it. */
export type ServiceStatus = "available" | "unavailable" | "budget_exhausted";

/** The result of `health()`. It never fails: every failure is `unavailable`. */
export interface Health {
  status: ServiceStatus;
  /** With `budget_exhausted`: when to check again, in ms since epoch (the next 00:00 UTC). Otherwise null. */
  retryAt: number | null;
  /**
   * With `unavailable`: why, for your logs only; do not branch the interface on it.
   * `invalid_service_url` means the `serviceUrl` option was refused. Otherwise null.
   */
  reason: "network" | "timeout" | "http_status" | "bad_response" | "no_snapshot" | "invalid_service_url" | null;
  /** When the answer arrived, in ms since epoch. */
  checkedAt: number;
}

// ─── Session ─────────────────────────────────────────────────────────────────

/** The limits of a session (docs/03 §4.1). Before any session, the service's default values. */
export interface Limits {
  messagesPerSession: number;
  jobOffersPerSession: number;
  maxMessageChars: number;
  maxTurnsPerConversation: number;
  jobOfferMaxPdfBytes: number;
  jobOfferMaxPdfPages: number;
  jobOfferMaxTextChars: number;
  jobOfferMinTextChars: number;
}

/** The current session. The token itself is never exposed. */
export interface SessionInfo {
  /** ISO 8601 UTC. The session ends then, whatever happens; the next send creates a new one. */
  expiresAt: string;
  limits: Limits;
}

/** The conversation the next message continues. */
export interface Conversation {
  id: string;
  scope: Scope;
}

/**
 * The subset of the Web Storage API the client uses, to inject a store of your own (tests,
 * Node). The client writes one key, `askfolio:session:<serviceUrl>`, holding the session
 * token, its expiry, the limits, the conversation id and its scope, as JSON.
 */
export interface SessionStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Where Turnstile runs. Either give a container, and the client loads Cloudflare's script
 * when a session is needed (never at load), renders the challenge in a child element it adds
 * to the container, and removes that child once the session exists; or give `getToken`, if
 * you render Turnstile yourself (action `TURNSTILE_ACTION`) or run without a browser.
 */
export type TurnstileOptions =
  | {
      /**
       * The element the challenge goes in, or a function returning it when needed (for an
       * interface rendered later). Keep it in the layout whenever the chat can send: a
       * session may be renewed during a send, and an interactive challenge must be visible.
       * It is empty except while a challenge is shown, so `:empty { display: none }` works.
       */
      container: HTMLElement | (() => HTMLElement | null);
      /** Default "auto". */
      theme?: "auto" | "light" | "dark";
      /** Default "normal". "flexible" fills the container's width. */
      size?: "normal" | "flexible" | "compact";
      /** Default "always". "interaction-only" shows the challenge only when the visitor must act. */
      appearance?: "always" | "interaction-only";
    }
  | {
      /**
       * Returns a fresh Turnstile token for `siteKey`, or null on failure. Called once per
       * session attempt; a token is single-use. Cloudflare's test keys give the dummy token
       * `XXXX.DUMMY.TOKEN.XXXX`, accepted only by a service running with the test secret.
       */
      getToken: (siteKey: string, signal: AbortSignal) => Promise<string | null>;
    };

/** Options of `new AskfolioClient()`. */
export interface AskfolioClientOptions {
  /** The service's base URL, for example "https://askfolio-jane.fly.dev". http(s), no query or fragment. */
  serviceUrl: string;
  turnstile: TurnstileOptions;
  /**
   * Where the session is kept between page loads. "session" (default) uses `sessionStorage`:
   * a page load in the same tab keeps the session and the conversation, until the tab closes
   * or the session expires; it falls back to memory when the storage is unavailable or refuses
   * a write. "memory" keeps nothing across page loads. Never `localStorage`, never a cookie.
   */
  storage?: "session" | "memory" | SessionStore;
  /**
   * The `fetch` to use; defaults to the global one, looked up when a request is made. Outside a
   * browser, wrap it to add an `Origin` header the service allows: browsers send it, Node does not.
   */
  fetch?: typeof fetch;
}

// ─── Turns ───────────────────────────────────────────────────────────────────

/** A step of the work in progress (docs/03 §8.2). Show it as a transient status line. */
export interface Progress {
  stage: "exploring" | "writing" | "verifying";
  /** With "exploring": the tool called. Absent while a job offer's requirements are being read. */
  tool?: "list_files" | "search_files" | "read_file";
  /** With a tool: the virtual path it was called on. A name, never content. */
  path?: string;
}

/** A file the answer was built from. Names only, never content, for every tier. */
export interface SourceFile {
  path: string;
  kind: "profile" | "index" | "card" | "file";
  /** Present for "card" and "file". */
  projectId?: string;
  /** Present for "card" and "file". */
  tier?: "public" | "private" | "summary-only";
}

/** A chat message to send, and what to call while the answer arrives. */
export interface MessageRequest {
  scope: Scope;
  /** Normalised and checked against `limits.maxMessageChars` before anything is sent. */
  message: string;
  /**
   * The whole text to show so far: replace what you show with it, never append. Called as the
   * answer streams, and once more with `final: true` and the authoritative text, which may
   * differ from what streamed (a turn that switched to checked mode mid-way streams only a
   * prefix). A checked answer arrives in one call. It is Markdown: render it with
   * `renderMarkdown` from askfolio-markdown.js, or as text; never with `innerHTML`.
   */
  onText?: (text: string, final: boolean) => void;
  /** Work in progress. During streaming it is transient: the next `onText` means text resumed. */
  onProgress?: (progress: Progress) => void;
  /**
   * The conversation this message continued is gone (session expired or purged): the message
   * is being resent once, in a new conversation, and the assistant no longer has the earlier
   * context. Called before the new answer starts; tell the visitor.
   */
  onConversationExpired?: () => void;
}

/** A completed answer. */
export interface Answer {
  /** The authoritative final Markdown, the same text as the last `onText` call. */
  text: string;
  /** "buffered": the answer was checked before delivery, or the turn switched to checked mode. */
  mode: "streamed" | "buffered";
  /** "refused": `text` is the fixed refusal. "rewritten": the answer was rewritten after a check. */
  validation: "not_required" | "passed" | "rewritten" | "refused";
  sources: SourceFile[];
  turnId: string;
  /**
   * The conversation the turn was saved in; `client.conversation` now points to it, unless
   * `newConversation()` or `forget()` was called during the turn. Null if not saved.
   */
  conversationId: string | null;
}

/**
 * A job offer: pasted text, or a PDF. The PDF goes to the service only, as the form field
 * `file` with the fixed file name `offer.pdf`: the visitor's own file name never leaves the
 * browser. Nothing is stored.
 */
export type OfferInput = { text: string } | { pdf: Blob };

/** A job offer to send, and what to call while it is analysed. */
export type OfferRequest = OfferInput & {
  onProgress?: (progress: Progress) => void;
};

/** A job-offer report (docs/09 §5). Render it as structured text, never as HTML. */
export interface JobOfferReport {
  formatVersion: 1;
  /** ISO 639-1 code of the offer's language. */
  language: string;
  summary: string;
  requirements: Requirement[];
  gaps: string[];
  questionsForCandidate: string[];
  /** The fixed notice that the analysis is AI-generated. Always present; show it first. */
  disclaimer: string;
  input: { kind: "text" | "pdf"; characters: number; pages?: number; truncated: boolean };
}

export interface Requirement {
  requirement: string;
  importance: "must" | "nice";
  match: "strong" | "partial" | "none" | "unknown";
  evidence: Evidence[];
}

export interface Evidence {
  /** "profile", or a project id. */
  projectId: string;
  description: string;
  /** Virtual paths, public projects only. */
  files?: string[];
}

/** What a job offer gives: a report, or a refusal to show as text. */
export type OfferOutcome =
  | { kind: "report"; report: JobOfferReport; sources: SourceFile[]; turnId: string }
  | { kind: "refused"; text: string; sources: SourceFile[]; turnId: string };

// ─── The client ──────────────────────────────────────────────────────────────

/**
 * A client of one Askfolio service, with no interface: the page owns every visual and every
 * interface state. Create one per page. Loading this module and constructing the client make
 * no request and read no storage.
 */
export declare class AskfolioClient {
  #private;
  /** Never throws. An invalid `serviceUrl` is logged once; `health()` then says `unavailable`. */
  constructor(options: AskfolioClientOptions);

  /**
   * Calls the service's health endpoint (5 s timeout) and says whether to show the chat.
   * Call it when the page loads and when the visitor opens the chat. The client never calls it
   * on its own, except inside `connect()` when it has not seen the Turnstile site key yet.
   */
  health(): Promise<Health>;

  /**
   * Makes sure a session exists. Resolves at once with a session restored from storage or
   * created earlier; otherwise runs Turnstile and creates one (calling health first if needed).
   * Optional: a send connects by itself. Call it when the visitor opens the chat or focuses
   * the input, so that the challenge runs while they type. Concurrent calls share one attempt.
   * A restored session is trusted until the service refuses it; the next send then renews it.
   */
  connect(): Promise<Result<SessionInfo>>;

  /**
   * Sends a message and delivers its answer. One turn at a time per client: a send during
   * another turn resolves to `busy` without a request. Continues `conversation` when its scope
   * equals `request.scope`, otherwise starts a new conversation. On a refused session (`401`)
   * the client creates a new one and resends once in a new conversation; on a conversation
   * the service no longer knows (`404`) it resends once in a new conversation; when the message
   * continued a conversation, both call `onConversationExpired`. A request the service admits
   * spends one message of the session's and the visitor's quotas, whatever happens next (a
   * dropped or stopped turn included); a request it refuses before admission (`401`, `404`,
   * `409`, `429`, `503`) spends none. The client cannot tell how much quota is left: do not
   * count it down from the number of sends.
   */
  sendMessage(request: MessageRequest): Promise<Result<Answer>>;

  /**
   * Checks a job offer as `sendOffer` will, without sending it: for an inline error as soon as
   * the visitor picks a file or types. Uses the session's limits, or the defaults before a session.
   */
  checkOffer(input: OfferInput): Promise<InputError | null>;

  /**
   * Checks, then sends a job offer, and delivers its report. Same rules as `sendMessage`: one
   * turn at a time, one resend after a `401`. The service answers `document_unreadable` for a
   * PDF it cannot read (scanned, encrypted, too many pages), as an `http` error.
   */
  sendOffer(request: OfferRequest): Promise<Result<OfferOutcome>>;

  /**
   * Stops the turn in flight, which resolves to `aborted`; does nothing without one. Its
   * quota is spent. A turn stopped before its final text arrived is not saved: the
   * conversation does not contain it. One stopped after the final text (`onText` with
   * `final: true`) may already be saved. The service frees the session's stream slot only when it sees the connection close,
   * so a send right after a stop may get `rate_limited` with a short `retryAfter` (5 s): wait
   * that long, then let the visitor resend. A session being created for the turn is not
   * cancelled; it is kept for the next send.
   */
  stop(): void;

  /** Forgets the conversation id: the next message starts a new conversation in its scope. */
  newConversation(): void;

  /**
   * Forgets the session and the conversation, in memory and in storage, and stops the turn in
   * flight. The next send needs a new session (a new Turnstile check).
   */
  forget(): void;

  /**
   * Stops everything, removes the Turnstile challenge and makes the client inert. Afterwards
   * `connect()`, `sendMessage()` and `sendOffer()` resolve to `aborted` without a request;
   * `health()` makes no request and resolves to `unavailable`; `checkOffer()` still checks,
   * since it sends nothing; the getters keep their last values. Storage is kept, so a new
   * client on the next page restores the session. For an interface that unmounts; a full page
   * load needs no call.
   */
  destroy(): void;

  /** Whether a turn (message or job offer) is in flight. */
  readonly busy: boolean;
  /** The session, restored or created; null before one exists or after it was refused. */
  readonly session: SessionInfo | null;
  /** The session's limits, or the service's defaults before a session. For counters and inline checks. */
  readonly limits: Limits;
  /** The conversation the next message in the same scope continues; null before the first saved turn. */
  readonly conversation: Conversation | null;
}

// ─── Helpers and texts ───────────────────────────────────────────────────────

/** Length of a message as the service counts it (code points after normalisation), for a counter. */
export declare function messageLength(text: string): number;

/** Length of a pasted job offer as the service counts it, for a counter. */
export declare function offerTextLength(text: string): number;

/**
 * The official AI disclosure (docs/06 §10, item 1). Show it permanently wherever the chat is
 * visible, in the page's language: this is your duty (rule 13, D22). You may say more next to it.
 */
export declare const AI_DISCLOSURE: Readonly<{
  readonly en: "AI assistant. Answers may contain mistakes.";
  readonly fr: "Assistant IA. Les réponses peuvent contenir des erreurs.";
}>;

/**
 * The fixed job-offer disclaimer (docs/09 §6). Every report carries it in `report.disclaimer`;
 * also show it next to the job-offer form (docs/06 §10, item 2).
 */
export declare const OFFER_DISCLAIMER: Readonly<{ readonly en: string; readonly fr: string }>;

/** The Turnstile action the service expects, for `getToken` implementations: "askfolio_session". */
export declare const TURNSTILE_ACTION: "askfolio_session";
```

### 1.2 `askfolio-markdown.d.ts`

```ts
/** Options of `renderMarkdown`. */
export interface RenderMarkdownOptions {
  /** The document that creates the nodes. Defaults to the global `document`; required outside a browser. */
  document?: Document;
}

/**
 * Renders an answer's Markdown into a fragment of allowlisted elements and text nodes, the
 * widget's renderer (docs/08 §9): no raw HTML, no images, no attributes but `href` on http(s)
 * links (opened in a new tab, `rel="noopener noreferrer nofollow"`) and `start` on ordered
 * lists; `h1` and `h2` become `h3`. An answer past the parser's bounds, or one it fails on, is
 * rendered as plain paragraphs. Insert the fragment with `replaceChildren` or `append`; a
 * framework needs a ref. Never throws, except with no `document` to build nodes with.
 * While text streams, re-render at most once per animation frame.
 */
export declare function renderMarkdown(markdown: string, options?: RenderMarkdownOptions): DocumentFragment;
```

### 1.3 Exported names

`askfolio-client.js`: `AskfolioClient`, `messageLength`, `offerTextLength`, `AI_DISCLOSURE`, `OFFER_DISCLAIMER`, `TURNSTILE_ACTION`; types `Scope`, `Result`, `ErrorCode`, `InputCode`, `InputError`, `AskfolioError`, `ServiceStatus`, `Health`, `Limits`, `SessionInfo`, `Conversation`, `SessionStore`, `TurnstileOptions`, `AskfolioClientOptions`, `Progress`, `SourceFile`, `MessageRequest`, `Answer`, `OfferInput`, `OfferRequest`, `JobOfferReport`, `Requirement`, `Evidence`, `OfferOutcome`.

`askfolio-markdown.js`: `renderMarkdown`; type `RenderMarkdownOptions`.

---

## 2. Usage example

A plain page script, the shape `docs/14` will teach: health, session, a streamed turn whose final message is authoritative, stop, a job offer, and a page load that keeps the conversation. The markup (a `#chat` panel, hidden by default, with `.disclosure`, `#log`, `#turnstile`, a form `#ask` with `q` and a `#stop` button, a form `#offer` with `pdf` and `text`, and `#report`) is left out.

```html
<script type="module">
import { AskfolioClient, AI_DISCLOSURE } from "/assets/askfolio-client.js";
import { renderMarkdown } from "/assets/askfolio-markdown.js";

const $ = (selector) => document.querySelector(selector);
const lang = document.documentElement.lang === "fr" ? "fr" : "en";
const scope = document.body.dataset.askfolioScope ?? "all";   // for example "project:askfolio"
const client = new AskfolioClient({
  serviceUrl: "https://askfolio-jane.fly.dev",
  turnstile: { container: $("#turnstile"), appearance: "interaction-only" },
});

// Askfolio returns no history: the page keeps what it shows, tied to the conversation id.
const LOG = "site:askfolio-log";
const load = () => { try { return JSON.parse(sessionStorage.getItem(LOG)) ?? {}; } catch { return {}; } };
const keep = (log) => { try { sessionStorage.setItem(LOG, JSON.stringify(log)); } catch {} };
function bubble(who, text = "") {
  const item = $("#log").appendChild(document.createElement("li"));
  item.className = who;
  if (who === "assistant") item.replaceChildren(renderMarkdown(text)); else item.textContent = text;
  return item;
}

if ((await client.health()).status === "available") {     // otherwise the chat stays hidden (rule 1)
  $("#chat").hidden = false;
  $(".disclosure").textContent = AI_DISCLOSURE[lang];     // permanent (rule 13)
  const log = load();
  if (log.id && log.id === client.conversation?.id) for (const [who, text] of log.items) bubble(who, text);
  $("#ask").q.addEventListener("focus", () => client.connect(), { once: true });
}

$("#stop").onclick = () => client.stop();
$("#ask").onsubmit = async (event) => {
  event.preventDefault();
  const input = event.target.q;
  const question = input.value;
  if (client.busy || question.trim() === "") return;       // one turn at a time: nothing is drawn
  input.value = "";                                        // cleared now: what is typed next is kept
  bubble("visitor", question);
  const answer = bubble("assistant");
  let frame = 0, draw = null;
  $("#stop").hidden = false;
  const result = await client.sendMessage({
    scope, message: question,
    onText: (text, final) => {                             // the whole text: replace, never append
      cancelAnimationFrame(frame);
      draw = () => answer.replaceChildren(renderMarkdown(text));
      if (final) { draw(); draw = null; } else frame = requestAnimationFrame(draw);
    },
    onProgress: (progress) => { answer.dataset.status = progress.stage; },
    onConversationExpired: () => bubble("note", "The earlier conversation expired; this is a new one."),
  });
  cancelAnimationFrame(frame);                             // no late frame: what streamed is drawn
  draw?.();                                                // now, before any notice goes under it
  $("#stop").hidden = true;
  delete answer.dataset.status;
  if (result.ok) {
    const log = load();
    const id = result.value.conversationId;
    keep({ id, items: [...(log.id === id ? log.items : []), ["visitor", question], ["assistant", result.value.text]] });
    return;
  }
  const notice = explain(result.error);
  if (notice) bubble("note", notice);                      // what streamed stays above the notice
  if (input.value === "") input.value = question;          // back in the input, unless they typed since
};

$("#offer").onsubmit = async (event) => {
  event.preventDefault();
  const file = event.target.pdf.files[0];
  const result = await client.sendOffer(file ? { pdf: file } : { text: event.target.text.value });
  if (!result.ok) {
    if (BAD_OFFER.includes(result.error.code)) event.target.pdf.value = "";   // the file cannot work: drop it
    return void ($("#report").textContent = explain(result.error));
  }
  const outcome = result.value;
  const lines = outcome.kind === "refused" ? [outcome.text] : [outcome.report.disclaimer, outcome.report.summary,
    ...outcome.report.requirements.map((r) => `${r.requirement} (${r.importance}): ${r.match}`)];
  $("#report").replaceChildren(...lines.map((line) => Object.assign(document.createElement("p"), { textContent: line })));
};

// Refused offers the visitor must change before sending again; a refused PDF still spends quota.
const BAD_OFFER = ["document_unreadable", "unsupported_media_type", "payload_too_large"];

function explain(error) {
  if (error.kind === "aborted") return "Stopped.";
  if (error.kind === "busy") return "An answer is still arriving.";
  if (error.kind === "input") return error.limit ? `Too long or too short (limit ${error.limit}).` : "Check your input.";
  if (error.kind === "turnstile") return "The verification failed. Send again to retry.";
  // Hide the chat only when the service refused before answering: degrade, never break the page.
  const refused = error.kind === "http" && (error.code === "budget_exhausted" || error.code === "service_unavailable");
  if (error.kind === "unavailable" || refused) { $("#chat").hidden = true; return ""; }
  if (error.kind === "http" && BAD_OFFER.includes(error.code)) return "This offer cannot be read. Paste its text instead, or use another file.";
  if (error.kind === "http" && error.code === "rate_limited") return `Please wait ${error.retryAfter ?? 60} seconds.`;
  if (error.kind === "http" && error.code === "conversation_limit") { client.newConversation(); return "This conversation is full; send again to start a new one."; }
  return "The answer was interrupted. You can send your question again.";   // stream, dropped, network
}
</script>
```

About 80 lines without the markup, over the target: the page's own message log is part of what decision 3 asks the example to show, and the review of this draft found four traps in a shorter version (a late animation frame drawing over a notice, the input cleared after the answer instead of at sending, the chat hidden on an error inside the stream, a refused PDF offered for an unchanged resend), which the example now avoids on purpose. The guide's version will add the contact link, the privacy notice, `Retry-After` handling with a timer and the accessibility points of `docs/08` §11.

---

## 3. Design notes

**Turn API: a promise of the outcome, plus callbacks.** `sendMessage` resolves once, to the answer or a typed failure. While it runs, `onText` gets the whole text to show (never a delta), `onProgress` the steps, `onConversationExpired` the resend. The rule that `message` replaces the deltas holds by construction: the client concatenates the deltas, then calls `onText(message.text, true)`. A page that only renders what `onText` gives is correct, even after a mid-turn switch where the deltas are only a prefix.
- *EventTarget* loses. Listeners outlive turns, so events of two turns can mix. Typed `CustomEvent` details take boilerplate. A forgotten `removeEventListener` leaks. And the outcome still needs a promise.
- *Async iterator* loses. The consumer writes the loop and the `switch`, and so owns the deltas-versus-message rule again. Failures would be thrown out of the loop, which contradicts "results, not exceptions". `break` would have to mean abort. And it is the least familiar shape for a plain script or an agent.
- *A mix* (iterator and callbacks) gives two ways to do one thing.

**Failures are results with a `kind`.** A thrown exception that nobody catches breaks a page (rule 1). The kinds follow what a page can do differently, not the transport. Pre-stream `service_unavailable` (hide the chat) and in-stream `service_unavailable` (offer a resend) differ, so `http` and `stream` are separate. A Turnstile problem is always `turnstile`, whether the script failed or the service refused the token, so a page needs one branch. Callbacks the page passes are guarded: if one throws, the client logs it with `console.error` and carries on.

**No per-call `AbortSignal`.** Since a client runs one turn at a time, `stop()` is unambiguous, and a stop button needs no controller bookkeeping. `destroy()` covers unmounting. A `signal` option on top would be a second way to do the same.

**Concurrency: one turn per client; a second send resolves `busy` at once.** The service allows one open stream per session (`ASKFOLIO_MAX_STREAMS_PER_SESSION`, default 1, **[checked]** in `docs/03` §10). Queueing would hide that a turn is waiting. Aborting the earlier turn would spend its quota silently. Session creation is shared between `connect()` and a send, as the widget's `Session.create` already does **[checked]**.

**Stop, then send at once.** The slot is released when the service sees the connection close, so a resend can get `429`. The client does not retry by itself. `docs/03` §11 forbids automatic retries of chat and job-offer requests **[checked]**, and the client cannot tell a concurrency `429` from a quota `429`: only `Retry-After` differs. The `stop()` comment and the guide state it, together with the two other facts a stop button hides: the stopped turn is not in the conversation, and its quota is spent.

**Persistence.** `storage: "session" | "memory" | SessionStore`. The client reads the storage lazily, on the first call or getter that needs the session, never at construction. Every access is in `try/catch`. When `sessionStorage` cannot be read, or refuses a write, the client switches to memory for the rest of the page's life and makes one attempt to remove its key, so that a stale entry does not come back on the next page. The key is `askfolio:session:<serviceUrl>`, so one site using two services keeps two entries. The value is `{ v: 1, token, expiresAt, limits, conversation: { id, scope } | null }`, and nothing else (decision 2). A malformed entry, or one whose `v` is unknown, is removed.

**Restore: trusted until a request says otherwise.** The only way to validate a token is a chat or job-offer request, which spends quota, so no request checks the session at load. An entry whose `expiresAt` is less than `CLIENT_SESSION_RESTORE_MARGIN_MS` (proposed: 60 s, a new constant in `@askfolio/shared`) from now is not restored, and is removed. A revoked or purged session costs one `401`, which the one resend absorbs with a new session and an `onConversationExpired` call.
- One caveat for the guide: "Duplicate tab" copies `sessionStorage` in every major browser **[assumed]**. Two tabs then share one session until it expires. Two streams at once get `429`, and both tabs continue the same conversation. That is a narrow case, and decision 2 already accepts it.

**Turnstile.** The container is given at construction, as an element or a function, because a session may have to be renewed during any later send, not only at `connect()`. The client never removes or empties the integrator's element. It appends its own child, renders into it, and removes the child once the session exists, on `destroy()` and on `forget()`. After a failed challenge, the child stays, so that Cloudflare's own error shows. The next attempt calls `turnstile.reset`, as the widget does **[checked]**. A Turnstile script the page already loaded is reused, as the widget does **[checked]** (`globalTurnstile()` in `turnstile.ts`).
- `getToken` is the alternative for a page that renders Turnstile itself (a framework wrapper, Turnstile used elsewhere on the page) and for tests and Node. It is the same seam as the widget tests' fake global.
- `theme`, `size` and `appearance` are passed through. The widget passes only `theme: "auto"` **[checked]**, and a custom interface needs `size: "flexible"` in narrow panels. `appearance: "execute"` is left out, because it needs an explicit `execute()` call that the session step does not make.

**What the widget imports: the low-level modules, not the class.** Criterion 1 allows no change of the widget's behaviour. The controller's flow (the waking label, the inline offer errors, the state transitions after each failure) is woven into `lifecycle.ts` **[checked]**. Moving it onto the class would change the widget's size and its timing, which is option C's job. The class is a thin layer over the same modules, so the risky code (SSE parsing, guards, the stall, Turnstile, the session request, the upload checks) has one implementation. The one subtle rule both would otherwise duplicate, which failure is resent and how, becomes one pure function (`resend.ts`, section 4) that both call. D22's "the widget and the client share one implementation of the contract" holds for everything but the class's own bookkeeping, and the widget's bundle does not grow by the class's size.

**Health is a call, not state.** The page owns interface state (out of scope: a state machine). `health()` returns one answer. The client keeps only the Turnstile site key from it, for `connect()`. Whether to re-check, and when (the widget does it on `open()` after 5 minutes, **[checked]** `WIDGET_HEALTH_MAX_AGE_MS`), is the page's decision. The guide will recommend the same rule. The `state` field (degraded) is ignored, as the widget ignores it **[checked]**.

**Input checks return codes and limits.** The page localises them. `limit` carries the number the message needs, so the page does not read `limits` again. The service's own refusals of an offer (`document_unreadable`, `unsupported_media_type`, `payload_too_large`) stay `http` errors with their codes: the contract tells them apart, and so can the page.

**`renderMarkdown` is a separate file.** It holds `marked`'s lexer, about 16 KB gzipped, three times the transport (section 5.4). It has no Copy button and no throttling helper. The Copy button is widget chrome (classes `code` and `copy` **[checked]** in `markdown.ts`), which an integrator styles and builds their own way. Throttling is three lines in the page (section 2).

**Node.** The client imports under Node and runs a full turn there with `fetch` (adding `Origin`), `getToken` and a `SessionStore` injected. That is how its tests run without a DOM. The guide documents the browser as the target and Node as working, with the `Origin` caveat. The declarations name DOM types (`HTMLElement`, `Blob`, `Document`): a TypeScript project needs the `DOM` lib, or `skipLibCheck`.

**Names.** `sendMessage` and `sendOffer` are symmetric, and avoid choosing between "analyse" (the repository's spelling, **[checked]** `normaliseOfferText`) and "analyze" (what most integrators type). `forget()` and `destroy()` differ on purpose: `forget()` erases the session, `destroy()` keeps storage for the next page.

**Layout: flat in `src/`, not a `src/client/` directory.** The existing modules keep their paths, so no existing test file changes, not even an import line (`session.test.ts`, `integration-guide.test.ts` and `report.test.ts` import `../src/turnstile.js` or `../src/stream.js`, and `build.test.ts` scans `src/` without recursing: **[checked]**). Criterion 1 then reads as "no existing test file is modified", which a reviewer checks with `git diff --stat test/`. The client boundary is enforced by a test on the import closure of `src/client.ts` (section 6), and stated in a header comment of each client module.

---

## 4. Extraction plan

### 4.1 The client modules

All are in `packages/widget/src/`. A **client module** imports only other client modules and the zod-free values of `@askfolio/shared`, and touches no DOM at import time.

| Module | Today | Change |
|---|---|---|
| `stream.ts` | `post`, `postJson`, `readFailure`, `parseRetryAfter`, the guards, `decodeEvent`, `readStream` **[checked]** | `post` and `postJson` take an optional last parameter `fetcher?: typeof fetch`. When it is absent, the call is `fetch(url, init)` on the global, looked up at call time. A user-supplied fetcher is invoked as `fetcher(url, init)`, never as a detached `window.fetch`, which throws "Illegal invocation" in browsers **[assumed]**. `readStream` returns `StreamEnd = "done" \| "aborted" \| "stalled" \| "closed" \| "invalid"` instead of `"dropped"` (the stall timer, the body's end or failure, an invalid event), and exports `isDropped(end)`. |
| `health.ts` | `checkHealth(serviceUrl, signal, timeoutMs)` → `HealthResult { state, siteKey, at }` **[checked]** | Optional `fetcher` parameter, and `HealthResult.reason` for the diagnostic. The widget ignores both; the mapping is unchanged. |
| `session.ts` | `new Session(host, serviceUrl, signal)`, which builds a `TurnstileChallenge(host)`; keeps `token` and `limits`; ignores `expiresAt` **[checked]** | `new Session(serviceUrl, signal, tokens: TokenSource, fetcher?)`, where `TokenSource = { token(siteKey, signal): Promise<string \| TokenFailure>; remove(): void }`. It keeps `expiresAt: string \| null`: null when unparseable, in which case the class does not persist the session. The response guard is unchanged, so the widget accepts exactly what it accepts today. New members: `restore(saved)`, `snapshot()` and an optional `onChange` callback, which the class uses for persistence; the widget uses none. `SessionFailure`'s Turnstile variant gains `reason`. |
| `turnstile.ts` | `new TurnstileChallenge(host)` appends a `<div slot="turnstile">` to `host` **[checked]** | `new TurnstileChallenge(parent: () => Element \| null, options: { slot?: string; theme?; size?; appearance? })`. It appends its own `div` (with `slot` when given) to `parent()`, and removes only that `div`. `token(siteKey, signal)` resolves to a token or to a failure reason: `script`, `challenge`, or `container` when `parent()` gives nothing. **The task 45 fix:** after `await loadTurnstile(...)`, if `remove()` was called or `signal` aborted meanwhile, it resolves to a failure without rendering (a generation counter that `remove()` increments), with its test. `loadTurnstile(doc)` is unchanged and takes the parent's `ownerDocument`. |
| `upload.ts` | `checkPdf` and `checkOfferText` return a `Label` (a copy key and its parameters) from `chat-view.ts`; `offerBody` takes a `File` **[checked]** | Both return `OfferProblem \| null`, with `OfferProblem = { code: "offer_pdf_type" \| "offer_pdf_too_large" \| "offer_text_too_short" \| "offer_text_too_long"; limit: number \| null }`. The `chat-view.ts` import goes. `offerBody` takes a `Blob`, and the part is still `new File([blob], "offer.pdf", { type: "application/pdf" })`. `megabytes` moves to the widget (`job-offer-view.ts`), since only copy uses it. |
| `resend.ts` (new) | the rule lives in `#turnFailure` and `#offerFailure` of `lifecycle.ts` **[checked]** | `resendPlan(failure, { hasConversation, alreadyResent }): "new_session" \| "drop_conversation" \| null`. `401` gives `"new_session"` (the conversation is dropped as well), `404 not_found` with a conversation gives `"drop_conversation"`, everything else, or a second failure, gives `null`. |
| `service-url.ts` (new) | `readServiceUrl` in `attributes.ts` **[checked]** | Moves here unchanged; `attributes.ts` imports it. |
| `disclosure.ts` (new) | `panel.disclosure` literals in `i18n.ts` **[checked]** | `AI_DISCLOSURE = { en, fr }`; `i18n.ts` uses `AI_DISCLOSURE.en` and `.fr`. Same strings, same output. |
| `storage.ts` (new) | none | Reads, validates, writes and removes the stored session; holds the fallback to memory. |
| `client.ts` (new) | none | Entry of `askfolio-client.js`: every public type of section 1.1 and the `AskfolioClient` class in this one file (section 5.3 says why), plus `messageLength`, `offerTextLength` and the re-exported constants (`OFFER_DISCLAIMER` is `JOB_OFFER_DISCLAIMERS` of `@askfolio/shared`, **[checked]** zod-free in `job-offer-report.ts`; `TURNSTILE_ACTION` comes from `limits.ts`, **[checked]** zod-free). Internally, `Failure` maps to `AskfolioError`, `HealthResult` maps to `Health`, and the turn loop follows the widget's `#runTurn`/`#readTurn` (session, POST, read, resend). |
| `markdown-entry.ts` (new) | none | Entry of `askfolio-markdown.js`: `renderMarkdown(markdown, { document })` calls the widget's `renderMarkdown(doc, markdown, { copyButton: null })`. `markdown.ts` is unchanged. |

### 4.2 What the widget imports afterwards

- `lifecycle.ts`: `Session` and `TurnstileChallenge`. It builds them as `new Session(serviceUrl, signal, new TurnstileChallenge(() => element, { slot: "turnstile", theme: "auto" }))`, which gives the same DOM as today. It also imports `checkHealth`, `post`, `postJson`, `readStream` and `isDropped` (its two `end === "dropped"` tests become `isDropped(end)`), `checkPdf`, `checkOfferText`, `offerBody` and `offerLength`, and `resendPlan`, which replaces the inline conditions of `#turnFailure` and `#offerFailure` with identical outcomes. The offer problems become labels through a new `offerLabel(problem): Label` in `job-offer-view.ts`.
- `i18n.ts`: `AI_DISCLOSURE`. `attributes.ts`: `readServiceUrl`.
- Unchanged: `element.ts`, `index.ts`, `chat-view.ts`, `markdown.ts`, `report-view.ts` and the rest.
- The widget does not import `client.ts`, `storage.ts` or `markdown-entry.ts`.

### 4.3 Order of work

1. Turnstile container and the task 45 fix. 2. Upload codes. 3. `readStream` end reasons, the fetcher and health's reason. 4. `resend.ts`, `disclosure.ts`, `service-url.ts`. Steps 1 to 4 keep the widget green after each one, with no new public surface. 5. `storage.ts` and `client.ts`. 6. `markdown-entry.ts`. 7. The build, the types and the size report.

---

## 5. Build and packaging plan

### 5.1 Output

`dist/` after `pnpm build`:

| File | Content |
|---|---|
| `askfolio-chat.js`, `.map` | the widget, unchanged; still one file |
| `askfolio-client.js`, `.map` | the client: one ES module, no import, no custom element, no zod |
| `askfolio-client.d.ts` | its declarations, self-contained |
| `askfolio-markdown.js`, `.map` | the renderer, bundling `marked`'s lexer |
| `askfolio-markdown.d.ts` | its declarations, self-contained |

Each `.js` is built on its own. A single multi-entry Rolldown build would split the shared code into chunks, and `askfolio-chat.js` would stop being one file **[assumed]**, from how Rolldown splits code between entries; not run.

### 5.2 How it builds

`vite.config.ts` stays the widget's configuration, so `build.test.ts` and `pnpm dev` are unchanged. A new `scripts/build.mjs` calls Vite's `build()` three times: the widget with `emptyOutDir: true`, then the client and the renderer, each with `build.lib.entry` and `fileName` overridden and `emptyOutDir: false`. All three keep the `askfolio-source` condition and the `treeshake.moduleSideEffects` rule for `packages/shared/src/`.

What was verified **[checked, run in the scratch directory]**: separate `build()` calls with that resolve condition and that treeshake rule, on entries re-exporting today's `health.ts`, `session.ts`, `stream.ts` and `upload.ts` (and, separately, `markdown.ts`), each produced exactly one file with no zod marker and no `customElements`. Both files imported under Node 26 without throwing, with no `document` global and no `fetch` call. That run used `configFile: false`. Merging the overrides into `vite.config.ts`'s configuration is **[assumed]** to work as `build.test.ts`'s own override of `outDir` does.

`package.json`, `build`: `node scripts/build.mjs && node scripts/build-types.mjs && node scripts/check-size.mjs && node scripts/check-size.mjs --report dist/askfolio-client.js dist/askfolio-markdown.js`.

### 5.3 Types

What ships is the `.d.ts` that `tsc` emits for `src/client.ts` and for `src/markdown-entry.ts`, copied to `dist/askfolio-client.d.ts` and `dist/askfolio-markdown.d.ts`. A new `tsconfig.types.json` extends the widget's with `noEmit: false`, `emitDeclarationOnly: true`, `declarationMap: false` and an `outDir` under `os.tmpdir()`. `scripts/build-types.mjs` runs it, copies the two files, and fails if either contains an `import` or an `export … from`.

This works because of one rule: every public type is declared in the entry file itself, and every public member has an explicit type annotation. `tsc` then emits no import for the modules that `client.ts` uses only inside its method bodies.

What was verified **[checked, run in the scratch directory with the repository's TypeScript 7.0.2]**:
1. A class with `#private` fields, whose bodies call another module, emits a `.d.ts` with no import.
2. Adding one public getter typed with the other module's type makes `tsc` emit `import { type Failure } from "./internal.js"`, so the build's check catches that leak.
3. A consumer with the `.js` and the `.d.ts` side by side in a `vendor/` folder gets the types under both `moduleResolution: Bundler` and `NodeNext`, including a plain `.js` file with `// @ts-check`. In both, the expected errors appeared: an invalid scope literal, and `storage: "local"`.

The public types restate shared shapes (`ErrorCode`, `Limits`, `SourceFile`, `Progress`, `JobOfferReport` and its parts). The shared ones are `z.infer` types. Exporting them would make the declarations import zod, or inline zod's declarations through a declaration bundler. A type-equality test keeps the two sets identical: `Equal<A, B>`, compiled by `pnpm typecheck`. **[checked, run]**: `Equal` holds between hand-written `ErrorCode`, `Limits` (as `SessionLimits`), `SourceFile`, `Progress` (as `ProgressEvent`), `JobOfferReport` and `MessageEvent["validation"]` and the shared inferred types, and fails on a deliberate drift (one field removed). AGENTS.md says "Never redefine a shared shape locally". See open question 2.

Rejected:
- A declaration bundler (`rollup-plugin-dts`, `tsdown`, API Extractor): a new dependency, none is installed **[checked]**, and it would carry the `z.infer` types.
- Shipping multiple `.d.ts` files: the integrator copies one file per entry, as for the widget.
- A hand-written `.d.ts`: a third copy to keep in sync.

### 5.4 Size

`check-size.mjs` with no argument stays exactly as it is: the same file, the same threshold, the same failure rule. A new `--report <file>…` mode prints, for each file, `<name>: <n> bytes gzipped (<kB>); not checked against a threshold`, exits 0, and exits 1 only on a missing file.

Measured **[checked, run]**, as a lower bound: today's transport modules bundled alone come to 5 383 bytes gzipped, so the class will add a few KB. The renderer comes to 16 282 bytes gzipped. The widget's own size changes only by the upload-code mapping and the resend helper (estimate under 200 bytes, **[assumed]**). Criterion 1 says "any change of size has its entry in the budget", so the widget's measured size gets a `size-budget.json` entry if it moves at all.

### 5.5 `package.json`

```json
"exports": {
  ".": "./dist/askfolio-chat.js",
  "./client": { "types": "./dist/askfolio-client.d.ts", "default": "./dist/askfolio-client.js" },
  "./markdown": { "types": "./dist/askfolio-markdown.d.ts", "default": "./dist/askfolio-markdown.js" }
}
```

`sideEffects` stays `true` in this task. The target for publication (S39) is `["./dist/askfolio-chat.js", "./src/**"]`. Nothing reads the field today: integrators copy files, and inside the workspace it would apply to the widget's own sources. Changing it now carries a small risk for the widget's bundle and no gain. `dependencies` is unchanged: `build.test.ts` pins it to `@askfolio/shared` and `marked` **[checked]**.

### 5.6 Distribution

As `docs/13` §2 does for the widget: copy `askfolio-client.js` (and `askfolio-markdown.js` if used) to the site's static folder, optionally with the `.d.ts` for editors, and pin them in `askfolio-client.js.version` with the package version and the commit. That is the guide's job; this task adds no channel.

---

## 6. Test plan

New files in `packages/widget/test/`. No existing test file changes (section 3, "Layout").

**Criterion 2: the bundle.** `client-build.test.ts`, in the `node` environment, built like `build.test.ts` into a temporary directory:
- Exactly `askfolio-client.js` and `askfolio-markdown.js` (one file each).
- No zod marker (the regular expression of `build.test.ts`).
- No `customElements`, `attachShadow` or `extends HTMLElement`.
- No `import(` and no `require(`.
- Importing both files under Node, with `fetch` replaced by a counter, throws nothing and makes zero calls. No `document`, `window` or `sessionStorage` is defined during the import.
- `--report` prints both sizes.

`build-types` output: both `.d.ts` files exist and contain no `import` and no `export … from`.

`client-types.test.ts` holds the `Equal` assertions of section 5.3, compiled by `pnpm typecheck`. `client-modules.test.ts` checks the import closure of `src/client.ts`: client modules and `@askfolio/shared` only, and none of `chat-view`, `element`, `lifecycle`, `i18n`, `styles` or `a11y`.

**Criterion 3: the transcripts.** `client-transcripts.test.ts`. It reuses `transcripts()` and `events()` of `test/transcripts.ts` unchanged, and `jsonResponse`, `errorResponse` and `sseResponse` of `helpers.ts`. It injects `fetch`, `getToken` (the dummy token) and a `Map`-backed `SessionStore` into the client, so no global is stubbed.
- *Public scope, streamed*: `onText` gets growing texts, then `(message.text, true)`; `Answer` carries `mode: "streamed"`, both sources and the conversation id; `client.conversation` is set.
- *Private scope, buffered*: one `onText` call, which is final; the progress stages arrive in order.
- *Rejected, then rewritten*: the request carries the stored `conversationId`; `validation: "rewritten"`.
- *Budget exhausted*: `{ kind: "http", code: "budget_exhausted", status: 503, retryAfter: 28440 }`.
- *Job-offer analysis*: `{ kind: "report" }`; the multipart body has one part, the field `file`, whose file name is `offer.pdf` whatever the `File`'s name.
- *Cut before `done`* (the streamed body truncated before `event: done`): `dropped`/`closed`, and the final `onText` was still delivered. Cut after the first delta: `dropped`/`closed`.
- *Switch in mid-turn*: built from the streamed transcript's first delta, then `progress` events, then a `message` with `mode: "buffered"` and a text that does not start with the delta. The last `onText` and `Answer.text` equal the message, not the deltas.
- Stall: with fake timers, 45 s of silence on an open body gives `dropped`/`stalled`.
- An unknown event name inserted mid-stream is ignored. A `result` without `disclaimer` gives `dropped`/`invalid_event`. An `error` event followed by `done` gives `{ kind: "stream" }`.

**The client's own behaviour.** `client.test.ts`:
- *Resend*: a `401` on a turn with a conversation leads to one new session (`getToken` called twice), one resend without `conversationId`, and one `onConversationExpired` call. A `404 not_found` leads to one resend without the id and no new session. A second `401` surfaces as `http`/`unauthorized`, after exactly one resend. A job offer resends once after a `401`.
- *Storage*:
  - A valid entry is restored, with no request.
  - An entry inside the 60 s margin, or past its expiry, is not restored and is removed. A malformed entry is removed.
  - A `setItem` that throws switches to memory and the turn completes. `"memory"` never touches the store.
  - The stored JSON has exactly the keys `v`, `token`, `expiresAt`, `limits` and `conversation`.
  - A scope change drops the stored conversation. A `401` removes the stored session. `forget()` removes the key. The key carries the service URL.
- *Concurrency*: a second send during a turn gives `busy` with no request. `stop()` gives `aborted`, and the next send is accepted. `connect()` and a send share one session request.
- *Turnstile, container mode* (happy-dom, with `installTurnstile` from `helpers.ts`): the render goes into a child of the given container, with `action: "askfolio_session"`; the child is removed once the session exists; the container itself is untouched. The task 45 fix: `destroy()` while the script loads, then a load event, gives no render.
- *Rule 1*: a throwing `onText` is logged and the turn still resolves `ok`. An invalid `serviceUrl` constructs, logs once, and `health()` gives `unavailable`/`invalid_service_url`. No call rejects.
- *Texts*: `AI_DISCLOSURE` equals `panel.disclosure` in `COPY.en` and `COPY.fr`, and the strings of `docs/08` §8 and `docs/06` §10 item 1, read with `readDoc`.

`markdown-entry.test.ts`: for the inputs of `markdown.test.ts`, `renderMarkdown(text)` gives the same nodes as the widget's renderer with `copyButton: null`; the `document` option works; it never throws on hostile input.

**Criterion 1.** The existing suite runs unchanged. The widget's Turnstile DOM (`slot="turnstile"` child, removed after the session) stays covered by `session.test.ts` as it is today.

---

## 7. Open questions for the owner

1. **A size threshold for the two new files?** The default proposed here: print their sizes on every build (`--report`), check none of them, and keep the widget's check exactly as it is. A threshold per file (a second `size-budget` entry list, with the same 2 KB rule) can follow once the owner's integration has settled the client's size. The zod and custom-element assertions guard the regression that matters most now.
2. **The public declarations restate shared shapes.** Shipping the `z.infer` types would put zod into the client's declarations, so the client declares `ErrorCode`, `Limits`, `SourceFile`, `Progress` and `JobOfferReport` itself, and a compile-time equality test with `@askfolio/shared` fails on any drift. This is a literal exception to AGENTS.md "Never redefine a shared shape locally", kept true to its purpose (one source of truth, enforced). Default: accept it, and record it as a "Decision (this document)" in `docs/14`, plus a line in `00-spec-feedback.md`. The reviewer of this draft adds that the convention itself (`AGENTS.md`, "Shared contracts") should then name the exception, or the two texts contradict each other.
