# 19 — Widget job-offer view, accessibility, demo page
**Status:** todo
**Depends on:** 17, 18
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
- Compose `demo` service wiring and Docker: 20. Manual browser checks: 22 (checklist).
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
7. The size budget still passes (≤ 40 KB gzip).
8. Under an emulated `prefers-reduced-motion: reduce`, no animation or transition is applied to the launcher, panel or typing indicator.
9. `pnpm --filter ./examples/portfolio-demo dev` serves the page on `http://localhost:5173` and `curl` shows `<askfolio-chat`.
## Verification
```bash
pnpm --filter @askfolio/widget test
pnpm build
gzip -c packages/widget/dist/askfolio-chat.js | wc -c           # ≤ 40960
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
