# 45 — The widget starts twice when it upgrades
**Status:** done
**Depends on:** 28b
**Human required:** no
**Size:** S
## Goal
One `<askfolio-chat>` element runs one controller, however the page loads the script. A site's buttons always open the panel.

Found by task 28b, in a real browser. On a page load, the site's buttons and `open()` had no effect, while the launcher opened a panel on the default scope. The next loads worked, so a visitor meets it at random.

**The cause, from the code.** With `<script type="module" async>`, the normal case and the one `docs/08` §14 and `docs/13` recommend, the element is usually parsed before the module runs, so it is upgraded. An upgrade queues `attributeChangedCallback` for each attribute, then `connectedCallback`, with `isConnected` already true.

1. In `packages/widget/src/element.ts`, the first attribute callback passes the `isConnected` guard and calls `#connect()`, which starts controller A.
2. `connectedCallback` then calls `#connect()` again, which starts controller B and does not destroy A.
3. Both fetch health, and both call `#mount()` in `lifecycle.ts`, whose `shadow.replaceChildren` lets the last one win.
4. If A wins, the launcher is A's, while `open()`, `close()` and `state` go to B, whose panel never reaches the shadow root. B can still render a Turnstile child into the element.

**The evidence.** The service's log of the local trials of task 39 shows two `GET /v1/health` within 2 ms on each page load. The widget's tests miss it because `packages/widget/test/helpers.ts` creates the element with `createElement`, which is not an upgrade.
## Governing documents
- `docs/08-widget.md` §1 to §5 (the element, attributes, lifecycle), §12 (the size budget)
- `AGENTS.md` rule 1 (the host page never breaks)
## Scope
### In
- The fix in `packages/widget/src/element.ts`: attribute callbacks do nothing until `connectedCallback` has run, and `connectedCallback` starts one controller. Changing `service-url` or setting a missing one on a connected element keeps its behaviour (`docs/08` §2). Moving the element in the page still destroys and restarts it.
- **Tests that fail on today's code**, with no real service: an element in the document before the class is defined, then upgraded. Exactly one `GET /v1/health`; with the two health responses returned in either order, `open({ scope, draft })` shows the panel with that scope and draft, `close()` closes it and `state` agrees; the launcher and `open()` act on one panel; one Turnstile child at most.
- The size budget entry if the size moves (`docs/08` §12).
### Out (explicitly deferred to which task)
- Any other change to the widget. Task 44 touches its structure later.
- The copy of the widget on the site's `feat/askfolio-widget`: it belongs to the portfolio's own worksite, which takes a new build when it integrates.
## Deliverables
The fix, its tests and execution notes.
## Acceptance criteria
1. On the upgrade path, one controller runs and one health request goes out.
2. `open()`, `close()`, `state` and the launcher act on the same panel, whichever health response comes back first.
3. The widget's existing tests pass with no change of behaviour.
4. In a real browser against the local service (test keys), a page with the `async` module, reloaded several times: one health request per load in the service's log, and a page button opens the panel each time.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
docker logs deploy-askfolio-1 --since 2m 2>&1 | grep -c '"route":"/v1/health"'
```
## Notes for the implementer
- Check first that a new test fails on today's code, for the reason above. If the cause turns out to differ, stop and say so.
- **No paid call:** opening the panel and creating a session cost nothing; do not send a question. No production push: the service does not change, and the service's image does not serve the widget (check this and say so).
- **The local stack** runs on port 8787 and may stay up. Do not restart it unless you need to. Its allowed origins include `http://localhost:4000`, which is free for a test page you serve yourself, outside the repository. Do not touch the owner's site repository or workspace.
- **A browser:** the built-in pane (`mcp__Claude_Browser__*`) may refuse a page's files. If no browser works for you, say so: the supervisor runs criterion 4.
## Execution notes
**The cause is the one above.** It was proven before the fix, by a test and in a real browser.

**The fix.** `packages/widget/src/element.ts`: a private `#connected`, set by `connectedCallback` and cleared by `disconnectedCallback`, replaces `isConnected` in the guard of `attributeChangedCallback`. Only `connectedCallback` starts the controller on an upgrade. After connection, changing `service-url`, setting a missing one and changing another attribute behave as before, and moving the element still destroys and restarts it.

**The test.** `packages/widget/test/upgrade.test.ts`, 16 tests.
- happy-dom 21 does not follow the standard on an upgrade: it calls `connectedCallback` only, with no attribute callback, so a plain upgrade test passes on the old code. The test's class therefore replays one `attributeChangedCallback` per observed attribute from its constructor, before happy-dom calls `connectedCallback`. The test holds the standard's order by hand; it does not get it from the DOM library.
- A probe element in the real browser confirmed that order: each attribute with `isConnected=true`, then `connected`. No new dependency: `jsdom` is not in the workspace.
- On the old `element.ts`, 10 of the 16 fail. The 6 that pass are the 5 script-created checks, which pin behaviour that must not change, and "setting a missing service-url starts it" on the upgrade path. The failures:
  - `expected [ '/v1/health', '/v1/health' ] to deeply equal [ '/v1/health' ]`
  - order 1, 0, `open()`: `expected null not to be null`, the panel never reaches the shadow root
  - order 1, 0, launcher then `open()`: `expected '' to be 'A draft from a site button'`
  - missing `service-url`: `expected "error" to be called 1 times, but got 3 times`
  - order 0, 1 and the behaviour checks: 2 health requests where 1 is expected, or 3 where 2 is expected for a move
- With the fix, all 16 pass. No existing widget test was changed.

**Verification.**
- `pnpm lint && pnpm typecheck && pnpm test && pnpm build` in the container: exit 0. Tests: shared 312, state 273, widget 245, cli 755, service 819.
- Size: 36151 bytes gzipped, was 36144 (+7), threshold 36628, failure above 38676. No budget entry.

**Criterion 4: met, in the built-in browser pane.** The local service on port 8787 uses the test keys. The page was served on `http://localhost:4000` from outside the repository, with a button calling `open({ scope: "project:demo", draft })` and an `async` module. The module was after the element (as in `docs/08` §14) or before it (as in §1). A local variant of the page delayed the first health response by 300 ms, so that a first controller would mount last.
- **Old build:** 6 loads with the module after the element, 2 health requests on each: 5 plain loads, 1 to 3 ms apart in the service's log, and 1 with the delay. On that delayed load, the task's symptom: the button fired `askfolio:open` for `project:demo` but no panel reached the page, and the launcher then opened a panel on `all` with an empty input.
- **New build:** 10 loads (module after the element: 5 plain, 2 with the delay; module before it: 2 plain, 1 with the delay), 10 `/v1/health` lines in the service's log, at least 2.4 s apart. The button was clicked on 9 of them: on the tenth, a plain load with the module after the element, the pane refused the mouse click and that load counts for the log only. On each of the 9, the page's own count was 1, there was 1 panel, it was visible with the draft, the launcher was expanded, `state` was `idle`, and `askfolio:open` carried `project:demo`. Turnstile children were 0 or 1. On one load, `close()` hid the panel and the launcher reopened and closed the same panel with the draft kept. The console reader showed no error after the last load; earlier loads were not read for it.
- The log since the start of the work shows only `GET /v1/health`, and `OPTIONS` and `POST /v1/sessions` (6 sessions, all 201). No `/v1/chat` or `/v1/job-offer`: no paid call.

**The service's image does not serve the widget.** `deploy/Dockerfile` builds `@askfolio/service...` only, and `packages/service` depends on `shared` and `state` only, with no reference to the widget in its sources. In the running local image `askfolio:local`, no `askfolio-chat*` file exists, `/app/node_modules/@askfolio` holds `shared` and `state`, and four likely widget paths on port 8787 answer 404. No production push follows from this task.

**Not verified.**
- The production image was not inspected: production is out of bounds here. The conclusion rests on the Dockerfile, the sources and the local image.
- Only the pane's browser was used, no other engine.
- Two of the new build's 9 clicked loads used a real mouse click. The other 7 used `click()` from a script on the same button, because the pane could not take mouse input right after a reload when it had not drawn. That is the same handler, but not the same input path.
- `customElements.get` was undefined after the element was parsed on every browser load, including with the module before the element. The case where the class is already defined when the parser reaches the element was not seen in a browser. The fix does not touch it: the attribute callbacks then run before insertion, as before.
- The site's copy of the widget on `feat/askfolio-widget` still has the bug until the portfolio's worksite takes a new build (Scope / Out).

**Independent review** (Opus 5.5 High, in a new context, since Fable 5.1 is no longer available to the owner, 2026-11-06): approve.

- The reviewer ran old and new builds in Chromium 152 against a stub health endpoint, on the paths of the element's lifecycle: upgrade with any attribute first, parser-created with the class already defined, detached then inserted, `innerHTML`, `importNode`, `cloneNode`, move, `moveBefore`, changes while disconnected, removing and setting `service-url`, an iframe and back, quick reconnects. No path started zero or two controllers or kept a stale value. This closes the parser path that these notes left unseen.
- Confirmed: happy-dom calls only `connectedCallback` on an upgrade; the test's replay is faithful to the standard's order; 10 of the 16 tests fail on the old `element.ts`; the test counts, the size and the fact that the service's image does not serve the widget.
- The old code could start three controllers, not two, when another attribute came before `service-url`.

Arbitration by the supervisor: no change to this fix. Findings outside its scope, which predate it and are rare on a real page, go to task 44, which moves these modules:

- A controller destroyed while the Turnstile script loads can still render a child (`turnstile.ts`).
- With no controller, each attribute change logs the missing `service-url` error again (`element.ts`).
- No widget test removes `service-url` while connected.

Not verified: other browser engines, real Turnstile on this build (task 28b ran it on the build before the fix), and real mouse clicks on most loads. No production push: the service's image does not hold the widget. The site's copy on `feat/askfolio-widget` keeps the bug until the portfolio's worksite takes a new build.
