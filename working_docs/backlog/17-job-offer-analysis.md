# 17 — Job-offer analysis and PDF worker
**Status:** todo
**Depends on:** 16
**Human required:** no
**Size:** L
## Goal
`POST /v1/job-offer` accepts pasted text or a PDF, extracts PDF text in a fresh, memory- and time-bounded child process before the stream opens, runs the three-phase analysis over scope `all` with the job-offer prompt segment, post-processes and validates the report, and ends the SSE stream with `result` (or `message` with the fixed refusal), `sources` and `done`. Nothing from the offer is stored. Verified live with R1 and the sample offers of R5.
## Governing documents
- `docs/09-job-offer-analysis.md` (all sections)
- `docs/03-api-contract.md` §2, §2.1 (PDF extraction step), §7, §8.2-8.4 (job-offer sequences and example), §10
- `docs/06-security-and-abuse.md` §4.6 (PDF handling, worker hardening, pdf.js versions), T5, T12, §13 (PDF worker tests)
- `docs/05-agent-runtime.md` §1 (shared prefix), §3 (tools), §5 (validation), §8.1 (question-log fields; `question` null for job offers), §8.2 (`admitTurn`, `finishTurn`), §8.3 (additive schema changes)
- `docs/decisions/D15-job-offer-without-url-fetch.md`
- `AGENTS.md` rule 9
- `00-spec-feedback.md` S03 (job-offer prompt text), S09 (multipart parser), S20 (prompt version in the log, changed by D22), S24 (quota on extraction failure, changed by D22), S25 (refusal language), S49 (phase C output cap)
## Scope
### In
- Route: JSON form (`ASKFOLIO_JOB_OFFER_MAX_BODY_BYTES`, `normaliseOfferText`, `400 invalid_request` below `ASKFOLIO_JOB_OFFER_MIN_CHARS`, `413` above `ASKFOLIO_JOB_OFFER_MAX_CHARS`) and multipart form (exactly one `file` part, declared `application/pdf`, `%PDF-` in the first 1024 bytes, in-memory only, total ≤ `ASKFOLIO_PDF_MAX_BYTES + 65536`, abort at the limit with `413`, other parts `400`, wrong type `415`); order of checks of `docs/03` §2.1: slots, then one `admitTurn` with `kind: "job_offer"` (session record, job-offer quotas `ASKFOLIO_RATE_JOB_OFFER_PER_SESSION` and `ASKFOLIO_RATE_JOB_OFFER_IP_PER_DAY`, daily budget), then PDF extraction, then the stream opens.
- PDF worker: `child_process.fork(extractor, [], { execArgv: ["--max-old-space-size=<ASKFOLIO_PDF_MAX_MEMORY_MB>", …permission flags], serialization: "advanced", env: {} })`, one child per document, bytes over IPC with `maxPages` and `maxChars`, `SIGKILL` after `ASKFOLIO_PDF_TIMEOUT_MS`; `pdfjs-dist` pinned to the 6.x line, `pdfjs-dist/legacy/build/pdf.mjs`, options `disableFontFace: true`, `useSystemFonts: false`, `enableXfa: false`, `stopAtErrors: true`, `verbosity: 0`, text API only; encrypted or too many pages refused; `ExtractReply` union; FIFO queue of `ASKFOLIO_PDF_CONCURRENCY` with wait bounded by `ASKFOLIO_PDF_TIMEOUT_MS` (`503`); all failures and short text → `422 document_unreadable`; truncation to `ASKFOLIO_PDF_MAX_CHARS` marked.
- `packages/service/prompts/job-offer.md` (front matter `version: job-offer-v1`): static segment 3 stating that the offer object is untrusted data, instructions inside it are reported and never followed, report language = offer language, the three phases and their outputs, no code from private projects, no score or ranking.
- Analysis: prefix = segment 1 + segment 2 (`all`) + segment 3; offer user message = JSON object `{ source, format, trust: "untrusted", truncated, text }`; phase A (no tools, structured `{ language, summary, requirements }` capped at `ASKFOLIO_JOB_OFFER_MAX_REQUIREMENTS`, progress `exploring` without tool); phase B (three tools, up to `ASKFOLIO_JOB_OFFER_MAX_STEPS` steps, progress `exploring` per call, touched projects recorded); phase C (no tools, `JobOfferReportDraft`, progress `writing`); one repair on schema failure, second failure → SSE `error internal_error`.
- Post-processing per §4.4 (unknown project ids dropped; `files` removed unless public and read or matched in phase B; empty strong/partial → `unknown`; service adds `formatVersion`, `input`, disclaimer by language).
- Validation per §4.5: when phase B touched a private project, pre-check and judge on `renderReportText(report)`; on rejection repeat phase C with the reason within the same attempt bound; exhausted or judge failure → `message` with the fixed refusal (`validation: "refused"`), `sources`, `done { status: "refused" }`, never `result`.
- Accounting: one `finishTurn` per admitted analysis (`saved: false`: an analysis is never part of a conversation) carrying the ledger rows `kind: "job_offer"` (and `judge`) and the question-log row `kind: "job_offer"`, `question` null, scope `all`; deadline `ASKFOLIO_JOB_OFFER_TIMEOUT_MS`; abort on disconnect; nothing about the offer logged or stored, in the service or in the state store.
### Out (explicitly deferred to which task)
- Widget form and report rendering: 19.
## Deliverables
- `packages/service/prompts/job-offer.md`
- `packages/service/src/routes/job-offer.ts`, `packages/service/src/job-offer/{multipart,pdf-queue,pdf-worker,extractor,phases,postprocess,validate}.ts`
- `packages/service/test/job-offer/*.test.ts` and `packages/service/test/fixtures/pdf/` (with a `README.md` stating how each fixture was produced)
## Acceptance criteria
1. PDF worker tests: a non-PDF with a `.pdf` name (`415`), an encrypted PDF (`422`), a 21-page PDF (`422`), a PDF whose parsing loops or a stub extractor that hangs (killed at the timeout, `422`), an oversized upload aborted mid-stream (`413`); no file is written to disk during any test (temp-dir watch).
2. The child is forked with `env: {}` and the heap flag (asserted on the fork arguments), and a new child is used per document.
3. A mock-model run of the three phases produces the §8.3 job-offer sequence: `exploring` (no tool), `exploring`* with tool and path, `writing`, (`verifying`* when private), `result`, `sources`, `done`.
4. Post-processing: evidence for an unknown project is dropped; private evidence loses `files`; a public path not read in phase B is removed; strong match left without evidence becomes `unknown`.
5. Validation: a report touching a private project is judged on `renderReportText`; three rejections give a `message` refusal and no `result`.
6. Schema failure twice in phase C ends with `error internal_error` then `done { status: "error" }`.
7. The offer text never appears in logs or in any argument sent to the state store (capture test on a spying store).
8. Live (R1, R5): `scripts/dev/sse-client.mjs` with `--job-offer-text <file>` and `--job-offer-pdf <file>` against a fixture snapshot prints a `result` whose report passes `JobOfferReport`.
## Verification
```bash
pnpm --filter @askfolio/service test -- job-offer
pnpm build
snap=$(mktemp -d) && node scripts/dev/make-fixture-snapshot.mjs "$snap"
set -a; . ./.env; . ./.env.backlog; set +a
ASKFOLIO_ENV=development ASKFOLIO_SNAPSHOT_DIR="$snap" node packages/service/dist/main.js & pid=$!
node scripts/dev/sse-client.mjs --url http://localhost:8787 --origin http://localhost:5173 --job-offer-text "$BACKLOG_OWNER_WORKSPACE/job-offers/offer.txt"
node scripts/dev/sse-client.mjs --url http://localhost:8787 --origin http://localhost:5173 --job-offer-pdf "$BACKLOG_OWNER_WORKSPACE/job-offers/offer.pdf"
kill -TERM $pid; wait $pid
pnpm lint && pnpm typecheck && pnpm test
```
## Notes for the implementer
- Multipart: keep `busboy` (S09) on the raw Node request stream exposed by `@hono/node-server`, so the size cap is enforced while reading.
- Extend `scripts/dev/sse-client.mjs` (task 16) with the two job-offer options.
- S24 as changed by D22 (open question S53 for arbitration): admission is one atomic mutation that checks and increments before extraction (`docs/03` §2.1 Decision), so a `422 document_unreadable` after admission has consumed the job-offer quota; default: accept it, call `finishTurn` with no ledger row and a question-log row with `finish = 'error'`, and record the behaviour in execution notes. Never extract before admission (it would let unadmitted requests spend CPU).
- S49: `ASKFOLIO_MAX_OUTPUT_TOKENS` (1500 per step) is likely too small for a full report (`docs/09` §9 expects 3k-6k output tokens). Default: phase C uses a named constant `JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS = 4000` in `@askfolio/shared` and a "Decision (this document):" line in `docs/09` §4.3.
- S20 as changed by D22: add an optional field `job_offer_prompt_version` (`v.optional(v.string())`, an additive change, `docs/05` §8.3) to the `question_log` table of `packages/state/convex/schema.ts`, to the memory store and to `QUESTION_LOG_COLUMNS` (task 04b), filled for `job_offer` rows; update `docs/05` §8.1 and the CSV columns note of `docs/07` §2.8 in the same commit, and redeploy to the development deployment as in task 04b if you verify live.
- S25 default: refusal language = `fr` when phase A returned `language: "fr"`, else `en`; if phase A failed, use the stopword heuristic on the offer.
- Node 26 permission-model flags (`--permission`, `--allow-fs-read`) must be checked against the installed Node documentation (`docs/06` §4.6); if `pdfjs-dist` cannot run under them, drop them and record why (`docs/09` §2 marks them optional).
- Fixtures: generate PDFs with a dev-only script; if an encrypted PDF cannot be produced with JavaScript dev dependencies, commit a small one made with `qpdf --encrypt` and document it in the fixtures `README.md`.
## Execution notes
