# 44 — Headless client
**Status:** todo
**Depends on:** none to start. It blocks no other task. A later worksite: the owner opens it once the widget's functional scope is closed (the owner, 2026-11-06). Answers that reach visitors still want task 42.
**Human required:** yes: the owner chooses the option below, approves the decision record and reviews the client's API.
**Size:** L
## Goal
An integrator who wants their own interface can build it on a documented client with no visuals. The widget stays the option for integrating with no effort, with its limits.

The owner's decisions, 2026-11-06:

- Keep two options: the widget, and a headless client for those who want to go further.
- The owner will use the headless client on their own portfolio, not the widget.
- It needs documentation and a guide.
- It invalidates neither the service nor the content, and blocks nothing today.

The owner considers the widget integration on the site's `feat/askfolio-widget` a success as a test of the integration guide (task 39).
## What the widget allows today
An integrator gets CSS variables, a few attributes, `open()`, `close()` and events. The panel can be sized (`--askfolio-panel-width`, `--askfolio-panel-height`); what is fixed is the bottom-right corner, and a visitor cannot resize it (`packages/widget/src/styles.ts`).
## The study
A read-only study, 2026-11-06: nothing was run or built. The supervisor rechecked the panel sizing, the token storage sentence, the `docs/03` §11 row, D13 and the size of `lifecycle.ts`. Check the rest before relying on it.

### The API already serves other clients
`docs/03` is written for "the widget (or any client)". `packages/cli/src/eval/runner.ts` and `scripts/dev/sse-client.mjs` are two clients other than the widget. Validation and buffering are server-side (`packages/service/src/chat/turn.ts`), so a custom client weakens neither.

### What is missing or awkward
- **Contract defect.** `docs/03` §11 says to resend "the same request" on `401`. Conversations belong to the old session, so that gets `404`. `docs/08` §5 correctly drops the id.
- **Token storage** is worded for the widget ("a private field of the widget instance", `docs/03` §4). A full page load loses the session and the conversation and costs a new Turnstile. The owner's site has four pages.
- **`message` must replace the deltas.** After a switch in mid-turn the deltas are only a prefix (`docs/03` §8).
- **Failures look alike.** `rate_limited` merges concurrency, session and IP causes; only `Retry-After` differs. A preflight refused with 403 has no CORS headers, so a browser probably sees `origin_not_allowed` as a network failure.
- **No discovery.** No list of scopes (S98 (a) kept it that way), no reading of a conversation's history. `limits` arrive only with a session.
- **There is no resume** (`docs/03` §8.1), and the preflight allows only `Authorization` and `Content-Type`.
- **A stop button is new behaviour.** The widget never aborts on `close()`. A slot is released when the stream ends, so abort then resend can get `429`, and the quota is already spent.

**A server-side proxy works, and is not recommended.** It must set `Origin` and still needs a browser Turnstile token. All visitors would share its IP against the per-IP quotas, and `ASKFOLIO_CLIENT_IP_HEADER` could carry the visitor's address only at the price of a header a direct caller can forge.

### Splitting `packages/widget`
The split holds for transport, not for orchestration.

- **Separates cleanly:** `stream.ts`, `health.ts`, `markdown.ts`.
- **Separates with small changes:** `session.ts` and `turnstile.ts` (the host is used only to append a child: take a container), `upload.ts` (returns i18n labels: return codes).
- **Does not separate today:** `lifecycle.ts`, one class of 1027 lines. `#setState` always renders, failure paths write to the panel mid-logic, and the stream handler drives the bubble directly. Replacing panel calls with events is feasible, and the turn, session, lifecycle and job-offer tests drive the element with a mocked fetch, so they would protect it.
- **Packaging:** `exports` has only `.` and no types, `sideEffects` is `true`, and `element.ts` extends `HTMLElement` at load, so an import under SSR probably throws. `build.test.ts` requires exactly one file and the size budget covers only `askfolio-chat.js`, so the client needs its own build. It must ship pre-bundled and free of zod, since the root of `@askfolio/shared` re-exports zod. A sixth package would also touch `deploy/Dockerfile`, the compose volumes, `scripts/check-deps.mjs` and `AGENTS.md`.
- **Distribution:** a built file that is copied and pinned, as `docs/13` §2 does. npm stays under S39.

### What stays with the integrator
| Topic | A library can | It cannot |
|---|---|---|
| Turnstile | Load it, render with the action, read the site key from health, a fresh token per try | Placement, CSP, Cloudflare hostnames matching the allowed origins, the privacy page |
| SSE | Parse, the 45 s stall, abort, dropped versus done, `message` replacing deltas, ignoring unknown events | Offer resume; the interrupted experience |
| Degraded states | Map health and codes to states, `Retry-After`, one resend | Render them, keep the site independent (rule 1), the contact link |
| AI disclosure | Export the official text in each language, refuse a report with no `disclaimer` | Force display: neither the service nor a library can enforce rule 13 on screen |
| Markdown | Ship the allowlist and the `WIDGET_MARKDOWN_*` bounds | Stop misuse of `innerHTML`: without the Shadow DOM the XSS boundary (T11) moves to the site. It returns a DOM fragment, so frameworks need a ref |
| Accessibility | Document `docs/08` §11, perhaps helpers for the live region and the focus trap | All of it is the site's |

Also: the disclosure wording of `docs/06` §10.1 differs from `panel.disclosure` (`docs/08` §8), so the guide needs one text. The guarantee that events carry no text (`docs/08` §4) ends, because the page holds the text. The fixed part name `offer.pdf` (`upload.ts`) becomes the client's duty.

### Documents and decisions
- **A decision record is needed under every option.** D13 says the portfolio "embeds the widget". Add D22, which amends D13, and set D13's status to "accepted, amended by D22", as D4 has for D21. D22 says how rules 1 and 13 read outside the widget, and whether a token may outlive a page.
- **`docs/02`** changes with that record (rule 16): principle 1, the Integrator definition, §3.1, §13. Apply S98 (b) in the same change. Add the item to `docs/11` first.
- **The guide:** a new `docs/14-headless-client.md`, modelled on `docs/13` and pointing to its sections 1, 4.2 to 4.4 and 7. `docs/13` gets a short fork at its top. `docs/08` stays the element's specification. `docs/03` gets the §4 and §11 fixes. A command `askfolio guide headless` is optional (`embed-guide.mjs`, `guide.ts`, `main.ts`, `docs/07` §2.11).
## Options
- **A. A guide and a reference example, no shared code.** Size M. No risk to the widget, but every integrator rewrites the SSE and failure logic, the owner first.
- **B. Extract transport into a client file free of zod, with a small class** (token, limits, conversation id, one resend) and a separate Markdown entry. The widget rests on the same modules, and interface state stays with the site. Size L, with A's documents included.
- **C. B plus a full state machine, the widget's controller reduced to a view.** Size L+, two tasks. The best deduplication, the largest regression and size risk.

**The study's recommendation, which the supervisor shares: B**, as a separate build inside `packages/widget`, with no sixth package for now. C waits until the owner's own integration shows real duplication.
## Questions for the owner, first
1. Which option.
2. May a token outlive a page? The owner's site has four pages, and today each full page load costs a new session, a new Turnstile and the conversation. `docs/03` §4 forbids storage today.
3. Which disclosure text is the official one, and does a disclosure the site renders meet the need of `docs/06` §10? The study could not settle the legal side.
## What task 28b would need, as facts
The owner has not decided, and nothing here decides it.

- **Open with the widget and migrate later:** 28b is unchanged. The migration later touches the element, the buttons, the theme and the notices. CSP entries, origins and keys stay. The browser checks on the site repeat; the service-side checks (resident set, `log export`, cron) do not.
- **Wait for the client:** 28b gains a dependency on this task, and its goal, snippet, documents and criteria 1 and 6 are rewritten. Task 39's privacy pages carry over; the element, buttons and theme do not. Its service-side checks could still run on a dummy page through its optional hosts and `mkcert` path, with the widget, publishing nothing.
## Governing documents
- `docs/02-architecture.md` §3.1, §13
- `docs/03-api-contract.md` §4, §8, §11
- `docs/06-security-and-abuse.md` §4.3, §10, T11
- `docs/08-widget.md`, `docs/13-integration-guide.md`, `docs/11-roadmap.md`
- `docs/decisions/D13-*.md`, `docs/decisions/README.md`
- `AGENTS.md` rules 1, 12, 13, 16
## Scope
Written for option B. It changes if the owner chooses otherwise.
### In
- D22 (amends D13), `docs/02`, `docs/11`, S98 (b).
- Move stream, health, session, Turnstile (a container parameter) and upload (codes, not labels) to client modules, which the widget imports.
- A small client class: session, conversation id, one resend on `401` and `404`, typed failures, abort. A Markdown entry.
- A second build output with its own printed size. `askfolio-chat.js` stays one file.
- `docs/14`, a fork in `docs/13`, `docs/03` §4 and §11, the `docs/06` §10 wording, a reference example.
### Out (explicitly deferred to which task)
- The controller's state machine (option C): a later task, if the owner's integration calls for it.
- Publication on npm or as a release (S39): the owner, after task 28b.
- New endpoints or error subcodes.
- The migration of the owner's site.
- Any weakening of Turnstile or quotas (rule 12).
## Deliverables
The client files and tests, the updated widget, D22, `docs/14`, the example, execution notes.
## Acceptance criteria
1. The widget's existing tests pass with no change of behaviour, and any change of size has its entry in the budget.
2. The client bundle holds no zod and no custom element, and imports under Node.
3. The client replays the transcripts of `docs/03` §8.4, including a cut before `done`, and a switch in mid-turn replaces the deltas.
4. An agent briefed with `docs/14` alone builds a page against the local service with test keys: one turn per scope, one job offer, the degraded states, the disclosure and notices shown.
5. `docs/14` states what the integrator owns: the disclosure, safe rendering, rule 1, accessibility.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
## Notes for the implementer
- A real Turnstile runs only on the real origin (S38). No paid call beyond the validation turns.
- **A trap for publication (S39):** the widget's `dependencies` list `@askfolio/shared` and `marked`, though the study found both bundled.
- **Not verified by the study:** the current size of the bundle and a client bundle's size, browser behaviour for CORS failures and Turnstile outside a Shadow DOM, Cloudflare's reaction to a proxy's `remoteip`, declaration bundling.
## Execution notes
