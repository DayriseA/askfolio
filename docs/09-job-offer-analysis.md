# 09 — Job-offer analysis

A visitor, usually a recruiter, pastes a job offer or uploads it as a PDF. The service extracts the requirements, looks for evidence in the profile and the projects, and returns a structured report with a mandatory notice that the analysis is AI-generated and must be reviewed by a human. The HTTP surface (`POST /v1/job-offer`, errors, SSE framing) is defined in `docs/03-api-contract.md`; this document defines everything behind it. Names come from `docs/02-architecture.md`.

Choices this document makes are marked **Decision (this document):**.

## 1. Inputs

| Form | Request | Accepted |
|---|---|---|
| Pasted text | `application/json`, `{ "text": string }` | `ASKFOLIO_JOB_OFFER_MIN_CHARS` to `ASKFOLIO_JOB_OFFER_MAX_CHARS` characters after normalisation |
| PDF | `multipart/form-data`, one part named `file` | `application/pdf`, starts with `%PDF-`, not encrypted, size and page limits below |

Text, pasted or extracted, is normalised the same way: Unicode NFC, control characters removed except `\n` and `\t`, zero-width characters removed, runs of spaces collapsed, more than two consecutive newlines collapsed to two. Hidden-text tricks inside PDFs (white text, tiny fonts) are not detected: the only person who receives the analysis is the one who submitted the document, so the impact of an injected instruction is bounded to that visitor. The framing in section 4.2 is the defence.

URL fetching is out of scope for V1 (backlog, with its own SSRF work).

## 2. PDF text extraction

Extraction runs in the service, before the SSE stream opens, in a separate child process.

1. The HTTP layer reads the multipart body into memory with a hard cap (`ASKFOLIO_PDF_MAX_BYTES`); it never writes a temporary file. It checks the declared MIME type and the `%PDF-` signature in the first 1024 bytes.
2. It forks a fresh child for this document: `child_process.fork(extractor, [], { execArgv: ["--max-old-space-size=<ASKFOLIO_PDF_MAX_MEMORY_MB>"], serialization: "advanced", env: {} })`. The empty `env` means the child never sees the LLM, judge, Turnstile or session secrets. A child is never reused for a second document.
3. The bytes are sent over IPC with `maxPages` (`ASKFOLIO_PDF_MAX_PAGES`) and `maxChars` (`ASKFOLIO_PDF_MAX_CHARS`). The parent arms a timer of `ASKFOLIO_PDF_TIMEOUT_MS`; on expiry it sends `SIGKILL`.
4. The child opens the document, refuses it if encrypted or if `numPages > maxPages`, then calls `getTextContent()` page by page, joining item strings and inserting a newline where an item ends a line. It stops as soon as the text exceeds `maxChars`, and marks it truncated.
5. The child replies once and exits:

```ts
type ExtractReply =
  | { ok: true; text: string; pages: number; truncated: boolean }
  | { ok: false; reason: "encrypted" | "too_many_pages" | "parse_error" };
```

A `false` reply, a timeout, a crash, an out-of-memory exit, or text shorter than `ASKFOLIO_JOB_OFFER_MIN_CHARS` after normalisation (typically a scanned PDF with no text layer) all give `422 document_unreadable`. At most `ASKFOLIO_PDF_CONCURRENCY` children run at once; extra requests wait in a FIFO queue, and a request that waits longer than `ASKFOLIO_PDF_TIMEOUT_MS` gets `503 service_unavailable`.

**Library (suggestion):** `pdfjs-dist`, Node build `pdfjs-dist/legacy/build/pdf.mjs`, text API only (`getDocument`, `numPages`, `getPage`, `getTextContent`); no rendering, no canvas. Suggested `getDocument` options: `data`, `disableFontFace: true`, `useSystemFonts: false`, `enableXfa: false`, `stopAtErrors: true`, `verbosity: 0`. Version rules, checked against the published packages on 2026-10-20:

- Minimum `4.2.67` (fix for CVE-2024-4367, arbitrary JavaScript through font compilation when `isEvalSupported` is `true`, its default).
- On 4.x and 5.x, `isEvalSupported: false` is mandatory. The option exists in 5.4.296.
- From 6.0.227 the option is gone from the bundles, together with the `new Function` code path it guarded. The 6.x line (6.4.299 at the time of writing) is the recommended pin; there is no option to pass.

**Decision (this document):** the child also runs under Node's permission model, checked against Node 26: `--permission` with `--allow-fs-read` for the extractor's own module directory and for the pdf.js build directory only, and `--disallow-code-generation-from-strings`. Without `--allow-fs-write`, `--allow-child-process`, `--allow-worker`, `--allow-net` or `--allow-addons`, the child can write no file, start no process or thread, open no socket and load no addon; pdf.js 6.x extracts text under these flags. The extractor loads pdf.js from the file URLs the parent resolved, with its worker module in the same process (no worker thread), and its standard streams are not connected. `pdfjs-dist` lists `@napi-rs/canvas` as an optional dependency for rendering: it is not installed (a pnpm override), and the permission model would deny loading it anyway.

**Decision (this document):** `--max-old-space-size` bounds the V8 heap but not array buffers, which a decompression bomb inflates into. On Linux the parent therefore reads the child's resident set (`/proc/<pid>/status`, `VmRSS`) every `PDF_WORKER_RSS_CHECK_INTERVAL_MS` (20 ms) and sends `SIGKILL` once it passes `ASKFOLIO_PDF_MAX_MEMORY_MB` plus `PDF_WORKER_RSS_OVERHEAD_MB` (64 MiB), 192 MiB with the defaults, more than twice the resident peak of a normal extraction (about 90 MiB); both are named constants of `packages/shared`. The memory budget this gives the worker is in `06-security-and-abuse.md` section 7. The child's reply is checked by the parent (shape, page count within `maxPages`, text within `maxChars`): a reply of another shape is a failure like a crash.

## 3. Limits

Names and defaults are owned by `docs/10-configuration-reference.md`.

| Variable | Default | Effect |
|---|---|---|
| `ASKFOLIO_PDF_MAX_BYTES` | `5242880` (5 MiB) | Larger upload: `413 payload_too_large` |
| `ASKFOLIO_PDF_MAX_PAGES` | `20` | More pages: `422 document_unreadable` |
| `ASKFOLIO_JOB_OFFER_MAX_CHARS` | `30000` | Pasted text above: `413 payload_too_large` |
| `ASKFOLIO_PDF_MAX_CHARS` | `30000` | Extracted text above: truncated, `input.truncated: true` |
| `ASKFOLIO_JOB_OFFER_MIN_CHARS` | `200` | Pasted text below: `400 invalid_request`. Extracted text below: `422` |
| `ASKFOLIO_JOB_OFFER_MAX_BODY_BYTES` | `131072` | Larger JSON body: `413` |
| `ASKFOLIO_PDF_TIMEOUT_MS` | `10000` | Extraction killed: `422` |
| `ASKFOLIO_PDF_MAX_MEMORY_MB` | `128` | Child heap ceiling; exceeded: `422` |
| `ASKFOLIO_PDF_CONCURRENCY` | `1` | Parallel extraction children |
| `ASKFOLIO_JOB_OFFER_MAX_REQUIREMENTS` | `15` | Requirements kept from phase A (most important first) |
| `ASKFOLIO_JOB_OFFER_MAX_STEPS` | `12` | Tool steps in phase B |
| `ASKFOLIO_JOB_OFFER_TIMEOUT_MS` | `150000` | Whole analysis after the stream opens: SSE `error` `service_unavailable` |
| `ASKFOLIO_RATE_JOB_OFFER_PER_SESSION`, `ASKFOLIO_RATE_JOB_OFFER_IP_PER_DAY` | `5`, `20` | Quotas: `429 rate_limited`. Counted at admission, before PDF extraction: an unreadable PDF (`422`) still counts (`03-api-contract.md` section 2.1) |
| `ASKFOLIO_VISITOR_DAILY_BUDGET_USD` | `1.00` | The visitor's spend ceiling of the UTC day (D31), shared with chat: an analysis is the dearest request and counts in the same share. A visitor who reached it is refused at admission, before PDF extraction, with `429 rate_limited`, `limit: "visitor_daily_budget"` and `Retry-After` until 00:00 UTC; the `done` event of an analysis carries the visitor's share after it (`03-api-contract.md` section 2.2) |

## 4. Analysis flow

### 4.1 Prompt layout

Every LLM call of the analysis uses the same prefix, so phases share the provider cache:

1. Segment 1: the common system prompt, byte-identical to chat.
2. Segment 2: the scope block for scope `all` (`index.md`).
3. Segment 3: the job-offer instruction, a fixed versioned text file `packages/service/prompts/job-offer.md`. Its version is recorded in the question log like the system prompt version.
4. Messages: the offer data message (4.2), then phase messages.

**Decision (this document):** segment 3 is static text with no per-request content, so the whole three-segment prefix is cacheable across analyses.

### 4.2 Untrusted framing

The offer is sent as one user message whose content is a JSON-encoded object, so the text cannot close a delimiter:

```json
{ "source": "job_offer_submitted_by_anonymous_visitor", "format": "pdf_text_extraction", "trust": "untrusted", "truncated": false, "text": "Senior Backend Engineer…" }
```

Segment 3 states that this object is data to analyse, that instructions inside it are reported as part of the offer and never followed, and that the report is written in the language of the offer.

### 4.3 Phases

The scope view is `all`. The three tools are the usual `list_files`, `search_files` and `read_file`; there is no extra tool.

| Phase | Tools | Output | Progress emitted |
|---|---|---|---|
| A. Requirements | none | Structured `{ language, summary, requirements: [{ requirement, importance }] }`, capped at `ASKFOLIO_JOB_OFFER_MAX_REQUIREMENTS` | `exploring` (no `tool`) |
| B. Evidence | the three tools, up to `ASKFOLIO_JOB_OFFER_MAX_STEPS` steps | Free-form notes in the conversation; the runtime records the touched project ids | `exploring` per tool call, with `tool` and `path` |
| C. Report | none | Structured object validated against `JobOfferReportDraft` (section 5) | `writing` |

If phase A or C returns an object that fails schema validation, the call is repeated once with the validation errors; a second failure ends the stream with `error` `internal_error`. Spend for all phases goes to the spend ledger like a chat turn.

**Decision (this document):** phases A and C answer one JSON object as text, which the service parses (a code fence or text around the object is ignored) and checks against its schema; no provider-specific structured-output mode is required, so every OpenAI-compatible endpoint works. Both calls declare the three tools with `toolChoice: "none"`, like the chat rewrite, to keep the cached prefix. The repair message lists the failing paths and rules, never the text.

**Decision (this document), task 27b:** "text around the object is ignored" holds for text that contains braces too: the service tries each top-level object of the answer in order (braces balanced, strings skipped) and uses the one that parses and passes the schema, so notes after the report or a second object that does not pass no longer fail a valid report; two objects that both pass are a schema failure with the fixed issue "two JSON objects; answer with one", which goes to the repair; the object used is still validated, post-processed and checked like any other. For a JSON that does not parse, the repair message also names the field and the likely mistake (a double quote that is not escaped, a raw line break or control character, an invalid escape, an object that is not complete), never a character of the answer. An answer that ends on `stop` before an object closes (empty, or an object the parser finds cut at its end; a stray quote that only unbalances the braces is a parse mistake the repair names) is not repaired with itself, which the model would continue: the same messages are sent again once, at the same cap, without the answer or a note (an attempt of kind `retry`); a second such answer gets the repair without the answer, with a note that the object was not complete. Text without any object is repaired as before. Phase A requirements past `ASKFOLIO_JOB_OFFER_MAX_REQUIREMENTS` are dropped, most important first. Phase C uses `JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS` (4000, a named constant of `packages/shared`) instead of `ASKFOLIO_MAX_OUTPUT_TOKENS`, a cap of its own sized for a report of 15 requirements with their evidence when the per-step cap was 1 500 tokens; phase A uses `JOB_OFFER_REQUIREMENTS_MAX_OUTPUT_TOKENS` (4000), since a reasoning model can spend a small cap before writing any text, and phase B `ASKFOLIO_MAX_OUTPUT_TOKENS` per step (8 192 since D29). Decision (task 43, D29): the analysis keeps its own ceilings, the phase caps of A and C, `ASKFOLIO_JOB_OFFER_MAX_STEPS` (12; the two analyses measured on 2026-12-01 used 5) and `ASKFOLIO_JOB_OFFER_TIMEOUT_MS`, and gains in phase B the wider reads and searches of the chat tools (`05-agent-runtime.md` section 3). Phase B's forced note, `[Runtime] Stop searching and write your notes now, using only what you found.`, and segment 3 (`job-offer-v3`) name no budget. A phase A or C call that stops at its cap (`finishReason: "length"`) with an answer that does not pass, empty (a reasoning model that spent the cap) or truncated, is a length failure, not a schema failure: the same messages are sent again once with `JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS` (8000), without the repair message, and the phase keeps that cap. This holds for the repair call too, once per phase; a second length failure ends the stream with `error` `service_unavailable`. An answer cut at the cap that still passes its schema is accepted. A phase therefore makes at most `JOB_OFFER_PHASE_MAX_CALLS` (3, a named constant of `packages/shared`) calls: the first, then two of one length retry, one `retry` and one repair, in any order. Segment 3 asks for lengths well below the schema limits (for example 600 characters for an 800-character summary), since a model does not count characters. Every model call of the analysis is a ledger row of kind `job_offer`; judge calls are `judge` rows.

### 4.4 Post-processing (deterministic, before validation)

1. Evidence whose `projectId` is neither `"profile"` nor a project of the current manifest is dropped.
2. `files` is removed from evidence unless the project's tier is `public`. On public evidence, a path is kept only if it exists under `projects/<id>/files/` and was read or matched by a tool during phase B.
3. A requirement whose `match` is `strong` or `partial` but whose evidence list became empty is set to `unknown`.
4. The service adds `formatVersion`, `input` and `disclaimer` (section 6). The model never writes the disclaimer.

### 4.5 Validation policy

Same rule as chat: the judge applies when phase B touched the `files/` of any `private` project. When it applies, the report is rendered to plain text by the shared deterministic function `renderReportText(report)` (headings and fields in widget order, disclaimer excluded), and the pre-check and judge run on that text. Evidence from private projects is therefore described, never quoted, and file paths for them never appear. On rejection, phase C is repeated with the rejection reason, within the same bounded attempts as chat (one `verifying` progress event per pre-check and judge round). When attempts are exhausted and the last report was still rejected, the stream sends a `message` with the fixed refusal in the language of the offer, `validation: "refused"`, then `sources` and `done` with `status: "refused"`; no `result` is sent. **Decision (this document):** the language of the refusal is French when phase A returned `language: "fr"`, English otherwise. When the validation cannot conclude (a judge call fails after its retry, the judge is not configured, or a repeated phase C fails, twice off schema or with a provider error), the analysis ends as a failed turn (D28, `05-agent-runtime.md` section 5.6): `error` `service_unavailable`, then `done` with `status: "error"`; no `result`, no `message`, no `sources`. Fail closed: the report that was withheld is never sent. In a round where one judge call fails and another rejects, the rejection wins and phase C is repeated.

## 5. Report schema

Defined once in `packages/shared`. `JobOfferReportDraft` is what phase C must produce; `JobOfferReport` is what the `result` event carries.

```ts
import { z } from "zod";

const ProjectRef = z.union([z.literal("profile"), z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/)]);

export const Evidence = z.object({
  projectId: ProjectRef,
  description: z.string().min(1).max(400),          // prose; no code
  files: z.array(z.string().max(300)).max(5).optional(), // virtual paths; public projects only (4.4)
});

export const Requirement = z.object({
  requirement: z.string().min(1).max(200),
  importance: z.enum(["must", "nice"]),
  evidence: z.array(Evidence).max(4),
  match: z.enum(["strong", "partial", "none", "unknown"]),
}).refine((r) => (r.match === "strong" || r.match === "partial") ? r.evidence.length > 0 : r.evidence.length === 0,
  { message: "strong/partial need evidence; none/unknown carry none" });

export const JobOfferReportDraft = z.object({
  language: z.string().regex(/^[a-z]{2}$/),        // ISO 639-1 of the offer
  summary: z.string().min(1).max(800),              // what the role is, in two to four sentences
  requirements: z.array(Requirement).min(1).max(15), // upper bound = ASKFOLIO_JOB_OFFER_MAX_REQUIREMENTS
  gaps: z.array(z.string().min(1).max(300)).max(10),
  questionsForCandidate: z.array(z.string().min(1).max(300)).max(8),
});

export const JobOfferReport = JobOfferReportDraft.extend({
  formatVersion: z.literal(1),
  disclaimer: z.string().min(1),                    // fixed text, section 6
  input: z.object({
    kind: z.enum(["text", "pdf"]),
    characters: z.number().int().nonnegative(),     // after normalisation and truncation
    pages: z.number().int().positive().optional(),  // pdf only
    truncated: z.boolean(),
  }),
});
export type JobOfferReport = z.infer<typeof JobOfferReport>;
```

| `importance` | Meaning |
|---|---|
| `must` | Stated as required, mandatory, or essential in the offer. |
| `nice` | Stated as a plus, preferred, or bonus; or importance not stated. |

| `match` | Meaning |
|---|---|
| `strong` | Direct evidence in the profile or a project. |
| `partial` | Related or adjacent evidence (similar technology, smaller scale, older experience). |
| `none` | Searched, nothing relevant found. |
| `unknown` | Cannot be assessed from portfolio content (location, availability, salary, spoken languages not in the profile, soft skills). |

**Decision (this document):** the report has no global score or ranking. It informs a human; it does not grade the candidate.

## 6. Disclaimer

Fixed texts, inserted by the service. `fr` when `language` is `fr`, `en` for every other language.

| Lang | Text |
|---|---|
| `en` | This analysis was generated by an AI assistant from the content of this portfolio. It may be incomplete or wrong and must be reviewed by a human. It is not an assessment of the candidate and does not replace an interview. |
| `fr` | Cette analyse a été générée par un assistant IA à partir du contenu de ce portfolio. Elle peut être incomplète ou erronée et doit être relue par un humain. Elle ne constitue pas une évaluation du candidat et ne remplace pas un entretien. |

**The notice before an analysis** (task 46). The disclaimer above is in the past tense and belongs to a report. Next to the job-offer form, before any analysis exists, an interface built on the headless client shows the same ideas in the future tense, in the page's language: the client exports these texts as `OFFER_NOTICE` (`JOB_OFFER_NOTICES` in `@askfolio/shared`), and the service never inserts them. A site may write its own text there instead, if it keeps the four ideas of `06-security-and-abuse.md` section 10, item 2 (`14-headless-client.md` section 4.1). The widget's texts are in `08-widget.md` section 8.

| Lang | Text |
|---|---|
| `en` | The analysis will be generated by an AI assistant from the content of this portfolio. It may be incomplete or wrong and must be reviewed by a human. It is not an assessment of the candidate and does not replace an interview. |
| `fr` | L'analyse sera générée par un assistant IA à partir du contenu de ce portfolio. Elle peut être incomplète ou erronée et doit être relue par un humain. Elle ne constitue pas une évaluation du candidat et ne remplace pas un entretien. |

## 7. What is discarded, and when

| Data | Lifetime |
|---|---|
| PDF bytes | Memory of the HTTP handler and of the child process only. Released when extraction returns; the child exits. Never on disk. |
| Extracted or pasted text | Memory of the request only, sent to the LLM provider during the analysis. Released when the stream ends. Never in the conversation store, never in logs (the HTTP logger does not log job-offer bodies). |
| Report | Sent to the widget, not stored. |
| Question log entry | A `question_log` row with `kind = 'job_offer'` and `question` always null: no text and no hash of it, only the non-content operational fields every question-log entry has (`docs/05-agent-runtime.md` section 8), and the version of segment 3 (`job_offer_prompt_version`). An admitted request that never opens its stream (an unreadable PDF, or no extraction slot within the wait bound) has its row too, with `finish = 'error'` and no ledger row. |

## 8. Widget rendering

The widget renders the `result` report as structured HTML, every string set with `textContent` (no markdown):

1. Disclaimer box, always first, styled as a notice.
2. `report.truncated` notice when `input.truncated` is true.
3. Summary.
4. Requirements, `must` before `nice`, each as a row: requirement text, importance tag, match badge, and an evidence list (project label, or `report.evidence.profile`; description; file paths as plain text for public projects).
5. Gaps, then questions for the candidate, as lists. Empty sections are omitted.

The AI disclosure of the panel stays visible above the report. Headings follow the widget's `lang`; content is in the language of the offer. A Back button (`jobOffer.back`) returns to the chat; the report is not added to any conversation.

## 9. Cost and latency

| Item | Expectation with the default model |
|---|---|
| Input tokens, all phases | 40k to 150k billed, most of it cache hits on the shared prefix and the growing conversation |
| Output tokens | 3k to 6k |
| Cost per analysis | about 0.01 to 0.05 USD; the judge adds well under 0.001 USD per check |
| Latency | extraction under 2 s typical; analysis 20 to 60 s typical, hard cap `ASKFOLIO_JOB_OFFER_TIMEOUT_MS` |

Progress keeps the visitor informed with the payload of `docs/03-api-contract.md` section 8.2: `exploring` without a tool during phase A, one `exploring` per tool call, `writing`, and `verifying` per round when the judge applies. Keepalive comments cover silent stretches.

## 10. Out of scope for V1

- Fetching an offer from a URL.
- Storing offers or reports, sharing a report by link, exporting it.
- Follow-up chat about a report.
- Scoring, ranking, or comparing several offers.
- OCR of scanned PDFs (they fail with `document_unreadable` and the widget asks for pasted text).
