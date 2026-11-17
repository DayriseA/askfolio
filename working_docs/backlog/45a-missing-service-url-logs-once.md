# 45a — A missing `service-url` logs once
**Status:** todo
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
