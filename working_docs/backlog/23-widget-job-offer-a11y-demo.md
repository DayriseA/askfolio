# 23 — Widget job-offer view, accessibility, demo page
**Status:** done
**Depends on:** 21, 22
**Human required:** no
**Size:** M
## Goal
The widget's job-offer view works end to end (paste or PDF upload, client checks, progress, structured report rendered with `textContent`, refusal message, back to chat), the accessibility requirements of `docs/08-widget.md` §11 are implemented, and `examples/portfolio-demo/` is the development page of §15 that loads the local widget build, offers a button per scope and a job-offer button, and logs every `askfolio:*` event.
## Governing documents
- `docs/08-widget.md` §3 (`view: "job-offer"`), §7 (`status.uploading`, `status.readingOffer`), §8 (job-offer and report keys), §10 (report), §11 (accessibility), §12 (budget), §14 (integration recipe), §15 (development recipe)
- `docs/09-job-offer-analysis.md` §1, §3 (client-visible limits), §5 (report schema), §6 (disclaimer), §8 (rendering order)
- `docs/03-api-contract.md` §7 (multipart and JSON forms), §8.3 (job-offer sequences)
- `docs/06-security-and-abuse.md` §10.2 (disclaimer next to the upload control)
- `00-spec-feedback.md` S17 (demo page serving), S42
## Scope
### In
- Job-offer view opened by `open({ view: "job-offer" })` or `panel.jobOffer`: textarea, PDF file input (`accept="application/pdf"`), remove-file button, submit; client checks (type, size against `jobOfferMaxPdfBytes`, text length against min and max) with inline errors (`jobOffer.errorType`, `errorSize`, `errorTooShort`, `errorTooLong`) without leaving `idle`; `privacy.notice` and the disclaimer note above the form; `jobOffer.back`.
- Submission: JSON `{ text }` or `multipart/form-data` with one `file` part; `status.uploading` while sending, `status.readingOffer` until the first `exploring` with a tool; progress labels as in chat; `422 document_unreadable` → `jobOffer.errorUnreadable`; `429`, `503`, `401` handled as in chat.
- Report rendering from `result` per `docs/09` §8: disclaimer box first, `report.truncated` when `input.truncated`, summary, requirements `must` before `nice` with importance tag, match badge, evidence (project label or `report.evidence.profile`, description, file paths as plain text for public projects), gaps, questions; empty sections omitted; every string through `textContent`; headings in the widget `lang`.
- A refused analysis (`message` with `validation: "refused"`) renders as a message, never as a report; `askfolio:message` with `kind: "job-offer"` and no text.
- Accessibility §11:
  - launcher `<button>` with `aria-haspopup="dialog"` and `aria-expanded`;
  - panel `role="dialog"`, `aria-modal="true"`, `aria-labelledby` the title;
  - on open, focus to the input (or the first form field in the job-offer view); Tab trapped inside the panel; Escape closes; on close, focus returns to the element focused when `open()` was called;
  - message list `role="log"`; `aria-busy="true"` while an answer streams; the final text announced once through a visually hidden `aria-live="polite"` region; progress labels announced at most once per stage;
  - Enter sends, Shift+Enter inserts a newline; every control labelled from the copy table;
  - touch targets ≥ 44×44 px; default colours meet WCAG AA; animations disabled under `prefers-reduced-motion`.
- `examples/portfolio-demo/`: `index.html` with `<askfolio-chat service-url="http://localhost:8787" …>`, buttons for `profile`, `all`, each fixture project id (`project:demo-public`, `project:demo-private`, `project:demo-summary`) with drafts, a job-offer button, the `askfolio:statechange` hiding logic of §14, console logging of every `askfolio:*` event; `dev` script on port 5173; a `prepare-assets` step copying `packages/widget/dist/askfolio-chat.js` into `examples/portfolio-demo/assets/` (gitignored) so the same folder works with the compose `demo` service (S17).
### Out (explicitly deferred to which task)
- Compose `demo` service wiring and Docker: 25. Manual browser checks: 27 (checklist).
## Deliverables
- `packages/widget/src/{job-offer-view,report-view,upload,a11y,focus-trap}.ts` and updates to existing modules
- `packages/widget/test/{job-offer,report,a11y}.test.ts`
- `examples/portfolio-demo/{index.html,package.json,demo.js}` and a copy script
## Acceptance criteria
1. Replaying the job-offer transcript of `docs/03` §8.4 renders the report in the order of `docs/09` §8 with the disclaimer first; a report containing `<b>` in a string renders it as text.
2. A refused job-offer stream renders a message and no report element.
3. Client checks: a non-PDF file and a file above `jobOfferMaxPdfBytes` are refused without any request; text below the minimum shows `jobOffer.errorTooShort`.
4. Multipart requests contain exactly one part named `file` with `Content-Type: application/pdf` (asserted on the mocked `fetch` body).
5. Focus: after `open()` focus is in the panel; Tab from the last control goes to the first; Escape closes and restores focus to the opener.
6. `role="dialog"`, `aria-modal`, `aria-labelledby`, `role="log"` and `aria-expanded` are present and toggle correctly.
7. The size budget still passes (≤ 40 KB gzip). (Superseded by task 27d: a trigger threshold, `docs/08` §12 and `packages/widget/size-budget.json`.)
8. Under an emulated `prefers-reduced-motion: reduce`, no animation or transition is applied to the launcher, panel or typing indicator.
9. `pnpm --filter ./examples/portfolio-demo dev` serves the page on `http://localhost:5173` and `curl` shows `<askfolio-chat`.
## Verification
```bash
pnpm --filter @askfolio/widget test
pnpm build
gzip -c packages/widget/dist/askfolio-chat.js | wc -c           # ≤ 40960 (until task 27d; now the threshold of size-budget.json, plus 2 KB)
(pnpm --filter ./examples/portfolio-demo dev & echo $! > /tmp/demo.pid); sleep 5
curl -s http://localhost:5173/ | grep -c "<askfolio-chat"        # 1
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:5173/assets/askfolio-chat.js   # 200
kill $(cat /tmp/demo.pid)
pnpm lint && pnpm typecheck && pnpm test
```
## Notes for the implementer
- The demo page and the compose `demo` service both use port 5173 (`docs/08` §15, `docs/10` §6): never run both at once (S17).
- Report strings come from the service in the offer's language; only headings follow `lang`.
- Keep the job-offer view lazy (created on first use) to protect the size budget.
- Do not add analytics or any third-party script to the demo page besides Turnstile, loaded by the widget.
## Execution notes
- **Done.** Job-offer view (`src/job-offer-view.ts`, created on first use by `open({ view: "job-offer" })` or the `panel.jobOffer` button next to the scope line): Back, title, `jobOffer.intro`, `privacy.notice`, the analysis disclaimer, then textarea, PDF input (`accept="application/pdf"`), file row with `jobOffer.fileRemove`, inline error, Analyse, and the result. Client checks and request body in `src/upload.ts` (type or `.pdf` name, size against `jobOfferMaxPdfBytes`, `%PDF-` in the first 1024 bytes; text length after `normaliseOfferText` against min and max; JSON `{ text }` or one `file` part `application/pdf`). The controller (`src/lifecycle.ts`) runs an analysis as one more kind of turn: `status.uploading` until the response, `status.readingOffer` until the first `exploring` with a tool, then the chat labels and `verifying`; `401` resends once with a new session; `422`, `415`, `413` show inline in `idle`; `429`, `503`, network and dropped streams as in chat. Report (`src/report-view.ts`): disclaimer box first, `report.truncated`, summary, requirements (`must` first, importance tag, match badge, evidence with project label or `report.evidence.profile`, description, paths as text), gaps, questions; empty sections omitted; every string through `textContent`; headings follow `lang`, content carries the offer's `lang`. A refused analysis renders as a message only. The form is emptied after a delivered report or refusal; no event or log carries the offer (rule 9).
- **Accessibility (§11).** `src/a11y.ts` (polite live region, deep active element) and `src/focus-trap.ts`; dialog keydown handles Escape and the Tab wrap; focus goes to the input or the first form field on open (first control when that field is disabled), and back to the opener on close; the log is `role="log"` with `aria-busy` during a turn and `aria-live="off"`, the final text, progress (once per stage), notices and inline errors are announced through the hidden region; fields carry `aria-describedby`/`aria-invalid`; form fields outlined with the muted colour, `:focus-visible` ring, muted placeholders, 44 px sources summary; the widget root declares `lang`. Default colours unchanged: every text pair of both palettes reaches 4.5:1 (tested). The existing reduced-motion rule covers launcher, panel and indicator (tested with happy-dom's emulated `prefers-reduced-motion`).
- **Shared (S85 (b)).** `REQUIREMENT_IMPORTANCES`, `REQUIREMENT_MATCHES`, `JOB_OFFER_DISCLAIMERS`, `jobOfferDisclaimer`, `renderReportText` moved to the zod-free `packages/shared/src/job-offer-report.ts` (plus `orderRequirements`, now used by `renderReportText` and the view), re-exported unchanged by `job-offer.ts`; no other package changed. The widget's `result` guard checks the fields it reads.
- **Demo page.** `examples/portfolio-demo/{index.html,demo.js,prepare-assets.mjs,serve.mjs,package.json}`: buttons for `profile`, `all`, `project:demo-public`, `project:demo-private`, `project:demo-summary` with drafts and a job-offer button, hidden by the §14 `askfolio:statechange` logic, a language toggle, console log of every `askfolio:*` event; `dev` runs `serve.mjs` (Node built-ins only, port 5173, serves the page, its script and the copied widget only) which copies the build into the gitignored `assets/` at start and whenever the build is newer (S17 default; S85 (i)). It binds `localhost` unless `--host` is given. On the host: `node scripts/container.mjs pnpm --filter @askfolio/widget build`, then `node examples/portfolio-demo/serve.mjs` (or `pnpm --filter ./examples/portfolio-demo dev`); in the container: `node scripts/container.mjs --ports pnpm --filter ./examples/portfolio-demo dev --host 0.0.0.0`. Open `http://localhost:5173` (the origin `ASKFOLIO_ALLOWED_ORIGINS` allows). Vite is no longer used by the demo (its dev client would be injected into the page).
- **Docs.** `docs/08` §8 gains `jobOffer.disclaimer` (the `docs/09` §6 text) and a sentence on where it is shown (S85 (a)). No control bytes in the changed docs. S17, S42 and S84 defaults applied; S85 (a) to (i) added with their defaults.
- **Deviations.** The task-22 test "a session refused with 429 enters limited…" raced a real 1 s `Retry-After` against `waitFor`'s 1 s timeout and failed about once in twelve runs under load; it now runs that wait on a fake clock. Lazy loading of a separate chunk is not used (`docs/08` §1: one module file); the view is lazy in the DOM only, and fits the budget.
- **Verification.** `pnpm --filter @askfolio/widget test`: 11 files, 195 tests passed (ten consecutive runs green). `pnpm build`: `askfolio-chat.js` 36 499 bytes gzipped (zlib level 6), budget 40 960; `gzip -c … | wc -c`: 36 156. Demo: `curl -s http://localhost:5173/ | grep -c "<askfolio-chat"` → 1, `/assets/askfolio-chat.js` → 200 (and `/serve.mjs` → 404). Baseline `pnpm lint && pnpm typecheck && pnpm test && pnpm build`: passed (shared 279, state 273, widget 195, cli 495, service 719 tests).
- **Flake seen once.** One full `pnpm test` run had one failing `@askfolio/service` test (name lost with the container's tmpfs log); the next seven full runs and three service-only runs were green. The service code is unchanged by this task (the moved shared functions are re-exported identically); not investigated further.
- **Follow-ups.** Task 25: the compose `demo` (nginx) serves the same folder, after `node examples/portfolio-demo/prepare-assets.mjs`. Task 27: manual browser checks (screen reader announcements, real Turnstile iframe in the focus order, mobile layout of the job-offer form); about 4.4 KB of budget remain.
- **Review.** Verdict approved; the three minors and two nits are fixed. (1) `serve.mjs` always binds `localhost` by default; `0.0.0.0` only through an explicit `--host`, which the container recipe passes (S85 (i), demo instructions above). (2) The labels test requires the icon buttons' `aria-label` to equal the copy-table text in both languages, never a glyph. (3) From a focused non-control, Tab and Shift+Tab move to the next and previous control in document order (`compareDocumentPosition`), wrapping only at the ends; tested from the welcome text and the title (S85 (d)). (4) An identical consecutive announcement alternates with a trailing zero-width space so that it is read again; tested (S85 (c)). (5) `setView` returns early when the view is unchanged. Widget: 197 tests; bundle 36 628 bytes gzipped.
