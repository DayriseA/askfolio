# 46a — The widget's texts above the job-offer form
**Status:** done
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
**Implementation** (implementer agent, 2026-11-24, on the task branch; not yet reviewed).

*What changed.* Above the job-offer form the widget now shows, in order: Back, the title, `jobOffer.intro` with the approved wording followed by `privacy.link`, then `jobOffer.notice` (the `role="note"` box), then the form. `privacy.notice` is no longer in the offer view; the chat view shows it above the input of an empty conversation as before. The report is unchanged and still starts with its own `disclaimer` (`report-view.ts`, covered by `report.test.ts`).

- `packages/widget/src/i18n.ts`: `jobOffer.intro` in both languages (the owner's texts, verbatim); `jobOffer.disclaimer` renamed `jobOffer.notice` and filled from `JOB_OFFER_NOTICES` instead of `JOB_OFFER_DISCLAIMERS`; header comment.
- `packages/widget/src/dom.ts`: `privacyNotice(doc, copy, parent)` became `withPrivacyLink(doc, copy, parent, key, className?)`: a paragraph with the text of `key` in a span, a space, then the link (hidden until `privacy-url` is set), exactly the structure the chat already had. The chat calls it with `"privacy.notice", "privacy"`, so its DOM, class and text are unchanged; the offer view calls it with `"jobOffer.intro"` and no class, so the intro keeps the plain paragraph style it had. `setLinks()` of the offer view drives the same link as before.
- `packages/widget/src/job-offer-view.ts`: uses the helper for the intro, drops the separate privacy paragraph, shows `jobOffer.notice`; header comment.
- `packages/widget/src/chat-view.ts`: the renamed helper, same arguments as before in effect.
- `packages/widget/src/styles.ts`: `.offer .privacy` removed from the margin rule, since no `.privacy` element is left in the offer view (`.offer>*` already sets `margin:0` on the intro paragraph).
- `packages/shared/src/job-offer-report.ts`: `JOB_OFFER_DISCLAIMERS` marked `/* @__PURE__ */`, as task 46 did for the notice, because the widget no longer uses it: the report shows the `disclaimer` the service sends, and `jobOfferDisclaimer` is not imported by the widget. Without the mark Vite kept the past-tense texts in `askfolio-chat.js` as dead code (+25 bytes more). The service (`postprocess.ts`) and the headless client (`OFFER_DISCLAIMER`) still import it and keep it. The comment of `JOB_OFFER_NOTICES`, which said the widget does not use it, is now true again.
- Docs: `docs/08` §8 (the `jobOffer.intro` row, the `jobOffer.disclaimer` row replaced by `jobOffer.notice` with the texts of `docs/09` §6, the paragraph under the table) and §10 (the privacy notice is in an empty conversation only; above the form, the intro, its link and the notice); `docs/06` §10 item 2 (the widget shows the future-tense notice next to the form; the separate "The widget's texts are in…" sentence folded into it); `docs/13` §4.4 (the list of what the widget displays was false on both points). `docs/09` §6 and §8 and `docs/14` say nothing about the widget's form that became false and are unchanged. No other document stated the old behaviour (grep for `jobOffer.disclaimer`, `privacyNotice`, "above the job-offer form", "next to the upload control", "logged anonymously").
- `packages/widget/size-budget.json`: one entry appended (36 793 bytes).
- `examples/portfolio-demo/assets/askfolio-chat.js`: git-ignored, filled on demand by `pnpm --filter @askfolio/portfolio-demo prepare-assets` (task 23, S17); nothing is committed for it, so nothing was done.

*Choices.* The key is `jobOffer.notice`, after the name `docs/09` §6 and `docs/06` §10 use ("the notice before an analysis"); it keeps the place of the former key in the table. The link follows the intro inside the same paragraph rather than in a paragraph of its own, as the owner's decision 2 says it "follows" the sentence and as the chat already renders its notice; the privacy sentence of the chat and the request not to share sensitive information are not repeated in the offer view.

*Tests (red, then green).* `packages/widget/test/job-offer.test.ts`, "view and form": the first test is rewritten (French, with `privacy-url`: the texts above the form are exactly Back, title, the new intro followed by "Confidentialité", and `JOB_OFFER_NOTICES.fr`; the note box holds the notice; no "journalisées anonymement"; the link is shown with its URL), and two are added (English without `privacy-url`: the new intro, the notice, no "logged anonymously", the link hidden without `href`, then shown once `privacy-url` is set; and the chat view after the offer view still shows `privacy.notice` with its link). Before the change, on the unchanged code: the first two failed (`expected [ 'Retour au chat', …(4) ] to deeply equal [ 'Retour au chat', …(3) ]`, and the same in English: five texts instead of four, the old intro, the privacy sentence and the past-tense disclaimer); the chat-view test passed, as intended for a guard of unchanged behaviour. After the change all pass. The copy-table test of `copy-and-theme.test.ts` checks the new `docs/08` §8 rows against `i18n.ts`.

*Verification.* `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'` exits 0. Tests: shared 313, state 273, widget 416 (414 before, +2), cli 764, service 819. Sizes gzipped: `askfolio-chat.js` 36 762 before, 36 793 after (+31; 36 818 before `JOB_OFFER_DISCLAIMERS` was marked pure), still one file; `askfolio-client.js` 9 754 and `askfolio-markdown.js` 16 405, unchanged.

*Not verified.* Nothing was checked in a real browser: the tests run under happy-dom, without layout, so the look of the intro with its link (plain paragraph, link in the default anchor style, as in the chat's notice) was not seen. The demo assets were not refreshed.

**Independent review and arbitration** (2026-11-24). A separate agent that did not write the change reviewed the diff of the branch against `dev`, the task file and the governing documents, and re-ran the full verification (exit 0, `askfolio-chat.js` at 36 793 bytes gzipped). It found no functional defect: the texts above the form, the unchanged chat notice, the report's disclaimer first, and every consumer of `JOB_OFFER_DISCLAIMERS` after the pure mark (the service, the built headless client and its declarations) were checked. The supervising agent arbitrated its three remarks:

1. *The checklist of `docs/13` §5, step 4, still said "the form with its disclaimer".* Accepted, fixed: the step now names the job-offer notice, as §4.4 of the same guide does.
2. *Removing `.offer .privacy` changes the hash of the widget's `<style>`, so a site that pins the hash in its Content Security Policy and updates the widget without recomputing it loses the styling.* Rejected: `docs/13` §4.1 already says the hash must be recomputed whenever the copy of the widget changes, most changes of the widget change its stylesheet, and a dead selector kept to hold a hash still would be a rule the project does not have.
3. *`docs/08` §8 said the report's disclaimer is written in the language of the offer (it predates this task).* Accepted as a correction of a few words in the paragraph this task rewrote: the disclaimer is the fixed text, in French for an offer in French and in English otherwise (`jobOfferDisclaimer`, and the same fact task 46 corrected in `docs/14` §3.1).

Both fixes are sentences in documents; lint and the tests were run again after them. No second review was asked for two sentences.

**Validated by the owner (2026-11-24).** The owner validated the result after the review and its arbitration; the task is merged into `dev`.
