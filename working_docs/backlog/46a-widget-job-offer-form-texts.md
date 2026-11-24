# 46a — The widget's texts above the job-offer form
**Status:** in-progress
**Depends on:** 46
**Human required:** yes: the owner opened it and approved the texts (2026-11-24), and validates the result before the merge into `dev`.
**Size:** S
## Goal
Above its job-offer form, the widget shows two texts that read wrongly there. Task 46 fixed both in the headless guide and its example, and left the widget alone because its scope was closed by task 45 (the owner, 2026-11-24).

1. **The disclaimer is in the past tense.** `jobOffer.disclaimer` is the report's disclaimer (`docs/09` §6: "This analysis was generated…"), shown above the form before any analysis exists (`docs/08` §8). Task 46 added a text in the future tense, `JOB_OFFER_NOTICES` in `@askfolio/shared`, which the headless client exports as `OFFER_NOTICE`: the widget should show it above the form and keep the report's disclaimer in the report.
2. **"Questions are logged anonymously" above the offer form.** `privacy.notice` is shown above the input of an empty conversation and above the job-offer form (`docs/08` §10). The text of an offer is never logged (`docs/06` §9), so the sentence misleads there. The form needs its own sentence, as the example of `docs/14` §3.2 has.
## The owner's decisions (2026-11-24)
1. **The notice above the form** is the future-tense text of task 46, `JOB_OFFER_NOTICES` of `@askfolio/shared`, in the widget's language. The report keeps its own disclaimer, first in the report, unchanged.
2. **The privacy sentence above the form** is the one of the headless example (`docs/14` §3.2). `jobOffer.intro` becomes:
   - `en`: "Paste the job offer or upload it as a PDF. The file and the text are not stored and not logged."
   - `fr`: "Collez l'offre ou déposez-la en PDF. Le fichier et le texte ne sont ni conservés ni journalisés."

   The privacy link (`privacy.link`, when `privacy-url` is set) follows it. The sentence of `privacy.notice` ("Questions are logged anonymously…") is no longer shown in the job-offer view; it stays above the input of an empty conversation, unchanged. The request not to share sensitive information is not repeated in the job-offer view.
3. **No control to close a notice** in the widget (see "Out").
## Governing documents
- `docs/08-widget.md` §8 (the copy table), §10, §12 (the size budget)
- `docs/06-security-and-abuse.md` §9 and §10, `docs/09-job-offer-analysis.md` §6
- `docs/13-integration-guide.md` §4.4
## Scope
### In
- `packages/widget/src/i18n.ts` and the job-offer view; `docs/08` §8 and §10; `docs/13` §4.4 if its list of what the widget displays changes; the widget's tests; the size budget entry.
### Out (explicitly deferred to which task)
- A control to close the widget's notices: the rule of task 46 is for an integrator's own interface. The owner decides separately whether the widget offers one.
## Deliverables
The two texts in the widget, the documents, the tests, execution notes.
## Acceptance criteria
1. Above the form, the widget shows the future-tense notice and a privacy sentence that is true for an offer; the report still shows its disclaimer first.
2. `dist/askfolio-chat.js` stays one file; a change of size has its entry in `size-budget.json`.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
## Execution notes
