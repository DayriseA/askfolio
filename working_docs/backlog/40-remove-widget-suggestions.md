# 40 — Remove the widget's built-in suggestions
**Status:** in-progress
**Depends on:** 35
**Human required:** no
**Size:** S
## Goal
The widget's panel no longer shows fixed questions. An empty conversation shows the welcome text and nothing else.

Prewritten questions belong to the site that embeds the widget. The site has its own buttons, and `open({ scope, draft, view })` already places a question in the input without sending it. The widget's three questions per scope kind are fixed texts that know nothing of the portfolio's content, so they can offer a question the content does not answer ("How do they like to work in a team?"), and no attribute removes or changes them.

Owner's decision, 2026-11-06: remove them. They do not become configurable.
## Governing documents
- `docs/08-widget.md` §7 (the `idle` state), the table of visible strings, §14 (the site's own buttons, which stay)
- `00-spec-feedback.md` S42 (a suggestion fills the input like a draft)
- `docs/decisions/D16-languages.md` (lists "suggested questions" among the widget's translated texts)
## Scope
### In
- `packages/widget/src/chat-view.ts`: the suggestions are no longer rendered, and the `suggestion` handler leaves the view's interface.
- `packages/widget/src/lifecycle.ts`: the `suggestion` handler goes.
- `packages/widget/src/i18n.ts`: every `suggest.*` key goes, in English and in French.
- `packages/widget/src/styles.ts`: the `.suggest` rules go. The rule shared with `.notice button` and `.challenge button` stays for those two.
- The widget's tests: `api.test.ts` (the suggestion test goes; the tests of `open({ draft })` stay), `a11y.test.ts` (the focus order of an empty panel), and any other that names them.
- `docs/08-widget.md`: the `idle` row, the sentence introducing the table of strings, and the `suggest.*` rows.
- Every other mention in `docs/` and `examples/`: search for them; the file list above is a starting point, not a proof. `docs/13` is on the branch of task 39 and names no suggestion.
- The size threshold of the widget (`check-size`): if the build says the bundle is now far under it, follow what the check says.
- S42: record that its first question no longer applies. Its other two answers stand.
### Out (explicitly deferred to which task)
- Any attribute, property or API to supply questions: rejected by the owner. `open({ draft })` is the mechanism.
- The site's buttons: tasks 39 and 28b.
## Deliverables
- The change above, with its tests and documents.
- Execution notes: what was searched, what was removed, the bundle size before and after, whether D16 changed and why.
## Acceptance criteria
1. In all three scope kinds (`profile`, `project:<id>`, `all`), an empty conversation shows the welcome text and no suggestion, in English and in French.
2. No `suggest.` key, no `.suggest` rule and no `suggestion` handler remains in `packages/widget/src`.
3. `open({ draft })` still fills the input and sends nothing.
4. The keyboard order of an empty panel is still correct, and focus still lands on an element that exists.
5. No document describes the removed questions as current.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
git grep -n -i -E 'suggest\.|\.suggest|suggestion\b' -- packages/widget/src docs/08-widget.md   # prints nothing
```
## Notes for the implementer
- **Frugality.** No paid call, no eval: no prompt changes, and these texts are not in the snapshot. No browser check is needed; the widget's tests cover the panel.
- **Do not touch** the local Docker stack, the host image `askfolio:0.1.0` or the owner workspace, which belong to task 38's session, nor the branch of task 39 or the site repository.
- **Task 39's validation run** waits for this task, so that the copy of the widget built for the site no longer holds these questions.
## Execution notes
