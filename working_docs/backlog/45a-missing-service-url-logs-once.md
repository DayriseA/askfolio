# 45a — A missing `service-url` logs once
**Status:** done
**Depends on:** 45
**Human required:** no
**Size:** S
## Goal
An `<askfolio-chat>` element with no `service-url` logs its console error once, as `docs/08` §2 says, however many of its attributes change afterwards. A test covers the removal of `service-url` from a connected element.

Left by the review of task 45, which fixed the double start and did not widen its scope. Task 44 fixed the third item of that review, in `turnstile.ts`, because it moved that module; it left these two, because its first acceptance criterion allowed no change of the widget's behaviour (the owner's decision 8 of 2026-11-16, in `44-headless-client.md`).

1. **The error is logged again at each attribute change.** With no controller, `attributeChangedCallback` in `packages/widget/src/element.ts` goes through the path that reads the attributes and logs the missing `service-url`, so a page that sets `lang`, `scope` or any other observed attribute on such an element gets the same error each time. `docs/08` §2: "Without it the element renders nothing and logs one console error."
2. **No test removes `service-url` while the element is connected.** `docs/08` §2 says a change of `service-url` resets the element (a new health check, the session discarded). Removing the attribute is the case no test pins: the controller must be destroyed, nothing must stay rendered, and setting the attribute again must start one controller.
## Governing documents
- `docs/08-widget.md` §2 (attributes), §5 (lifecycle), §12 (the size budget)
- `AGENTS.md` rule 1
## Scope
### In
- `packages/widget/src/element.ts`: one console error for a missing `service-url` per element, until the attribute is set; a removal of `service-url` on a connected element logs it once again, since the element stops working at that moment.
- Tests in `packages/widget/test/`: several attribute changes on an element with no `service-url` log one error; removing `service-url` while connected destroys the controller, leaves nothing rendered and no Turnstile child, and logs once; setting it again starts exactly one controller (one `GET /v1/health`).
- The size budget entry if the size moves.
### Out (explicitly deferred to which task)
- Any other change to the widget or to the client modules it shares with the headless client (task 44).
## Deliverables
The fix, its tests, execution notes.
## Acceptance criteria
1. The new tests fail on the code before the fix where they describe a defect (the repeated error), and pass after it.
2. The widget's existing tests pass unchanged.
3. `dist/askfolio-chat.js` stays one file; a change of size has its entry in `size-budget.json`.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
## Notes for the implementer
- Check the second item in the code before writing its test: the review of task 45 reported the missing test, not a defect. If the removal already behaves as described, the task adds the test and says so.
- The headless client has no element and no attribute: nothing here concerns `client.ts`.
## Execution notes

- 2026-11-17 (UTC): implemented on `backlog/45a-missing-service-url-logs-once`, based on `79a0270`. Implementation and review are complete; the task stays on its local branch pending the owner's explicit approval to merge into `dev`. No push or merge performed.
- Added one per-element boolean in `element.ts`: the missing/invalid URL error is logged once while no valid URL is available, and reading a valid URL clears the guard. No controller, transport or headless-client changes; the existing widget tests are unchanged. No specification change or open contract question was needed.
- Inspected removal before editing production code: the attribute callback already destroys and drops the controller, whose `destroy()` aborts requests, destroys the session/Turnstile challenge and clears the shadow root. The new removal/restoration test passed before the fix: removal while connected removes the pending Turnstile widget and child, leaves empty rendering and `unavailable`, and restoration starts one new controller/`GET /v1/health`. Removal itself was not broken.
- Red evidence: `node scripts/container.mjs -c 'pnpm --filter @askfolio/widget test test/missing-service-url.test.ts'` before the production fix exited 1: 2 failed, 1 passed. Changing six observed attributes without a URL logged 7 errors instead of 1; changing attributes after a valid URL was restored and removed logged 4 total instead of 2. Green evidence: the identical command after the guard passed all 3 tests. Coverage also checks that two separate elements each log their own error.
- Full verification: `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'` exited 0. All 153 test files / 2,574 tests passed (shared 312, state 273, widget 406, CLI 764, service 819). Widget build coverage confirms one ES module bundle. Docker access required tool escalation after the sandbox prevented a buildx activity-file write; the escalated container commands succeeded.
- Bundle measured by the container build's zlib level-6 size check: 36,748 bytes before the fix, 36,762 after (+14 bytes, 0.014 KB). Appended the 2026-11-17 UTC size-budget entry with that measurement and justification. Client/Markdown reports remain 9,690 / 16,405 bytes. No manual/browser check was requested or performed; no blocker remains before independent review.
- Independent review: GPT-6 Astra (high), separate from the GPT-6.1 Sol (high) implementer, reviewed the complete diff, new tests, governing documents and relevant lifecycle/helpers. No findings or unmet acceptance criteria. This was a static review; the reviewer did not repeat the implementer's successful container checks. The supervising agent examined the diff and accepted the review: no further correction or scope expansion is needed. `git diff --check` passed before commit.
