# 45 — The widget starts twice when it upgrades
**Status:** in-progress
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
