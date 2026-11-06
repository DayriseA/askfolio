# 40 — Remove the widget's built-in suggestions
**Status:** done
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
- **Removed.** `chat-view.ts`: the rendering and the `suggestion` handler of `PanelHandlers`; `lifecycle.ts`: its handler; `i18n.ts`: the 9 `suggest.*` keys in both languages; `styles.ts`: `.suggest` and `.suggest button`, the rule shared with `.notice button` and `.challenge button` stays for those two. `open({ scope, draft, view })` is unchanged, and no attribute, property or API replaces the suggestions. `setDraft`, `Copy.get` and `#handlers` keep other callers, so they stay.
- **Made dead by the removal, also changed.** `.welcome p{margin:0 0 8px}` becomes `margin:0`: the 8 px separated the text from the suggestions, and nothing visible follows it now; siblings in the log are spaced by its `gap`. `copy-and-theme.test.ts`: "the document table is parsed" asserted more than 70 rows, and the table now has exactly 70; the guard is lowered to 60, and the two tests that compare the table with the code, key by key, are unchanged.
- **Tests.** `api.test.ts`: the suggestion test is replaced by one that runs in the three scope kinds and both languages (criterion 1): the log holds the welcome text and no button. The tests of `open({ draft })` are untouched (criterion 3). `a11y.test.ts` (criterion 4): the log of an empty panel holds no control, and Tab from the welcome text reaches the input, Shift+Tab the job-offer button. The tests that focus lands in the input, or on another control when the input is disabled, are untouched and pass.
- **Searched.** `git grep -i suggest` over the whole repository outside `packages/cli` and the lockfile, then over `packages/cli` and `working_docs`; `three (questions|prompts)`, `starter`, `sample question`, `predefined`, `prewritten`, `canned`, `chips`, `fixed question`, `built-in question`, `example question`, `welcome` over `docs`, `examples`, `README.md`, `deploy`, `packages/widget` and `packages/cli/src`; `question` over `examples`, `README.md`, `docs/01`, `docs/11` and `docs/12`. Found outside the task's file list: D16 (below) and the size guard above. `examples/` and `README.md` name none. The other hits are unrelated: scan allow entries in `docs/04`, `docs/12` and the CLI, "suggest contacting the owner" in the system prompt and `docs/05`, `pdfjs-dist` as a suggested library, research reports. Past execution notes (task 22) stay as history; tasks 28b and 39 name the removal as a dependency.
- **D16 left as written.** Its list of examples still says "suggested questions". `docs/decisions/README.md` says a decision is never edited to say something else, and a record is dated history, so this does not fail criterion 5: `docs/08` owns the widget's texts. No new record either: D16's decision, the chrome in French and English selected by `lang`, stands and is not reversed, and `docs/02-architecture.md` names no suggestion.
- **S42.** A "Superseded in part in task 40" line records that the first question no longer applies; the other two answers stand and their code is untouched (no re-check of a hidden widget until reload, shared defaults until the session's `limits`; tested in `lifecycle.test.ts` and `api.test.ts`).
- **`docs/08`.** The `idle` row, the sentence introducing the table, the 9 rows. The `idle` row also says where prewritten questions belong (section 14, `open({ draft })`), so that the removal reads as a decision.
- **Bundle size.** Before 36637 bytes gzipped (35.8 KB), measured on the widget of this branch before the change, 9 bytes over the threshold within the margin. After 36144 bytes (35.3 KB), 493 bytes less. `check-size` passes and prints no advice: the size is 484 bytes under the threshold of 36628, and it asks for a lower threshold only beyond 2048 bytes under. `size-budget.json` is unchanged.
- **Verification.** `pnpm lint && pnpm typecheck && pnpm test && pnpm build` in the container: exit 0; shared 312, state 273, widget 224, cli 701, service 818 tests pass. Two earlier runs failed: a formatter finding on a blank line left in `api.test.ts`, then the size guard above; the full chain was rerun after each, since the failure had stopped the later steps. The grep prints nothing (exit 1); the built bundle holds neither `suggest` nor a former question. No browser check, as the task says; no paid call, no eval, nothing against Fly, Convex or the Docker stack.
- **Independent review** (Fable 5.1 High, 2026-11-06): approve. With the old widget sources put back over the new tests, the six empty-conversation cases, the a11y test and a key-by-key copy test all failed, so the tests catch the behaviour coming back. The reviewer flagged the edit of D16 against the rule of `docs/decisions/README.md` as a judgement call; the supervisor restored D16 and corrected the margin sentence above. These two changes touch only documents, so no test was rerun.
