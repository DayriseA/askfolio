# 44 — Headless client
**Status:** done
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
## The owner's decisions, 2026-11-16
Taken with the supervisor before any work started. They answer the three questions above and settle what the task left open. Where this section and the rest of the file disagree, this section wins.

1. **Option B.** Option C waits until the owner's own integration shows real duplication.
2. **The session may outlive a page, in `sessionStorage`.** For the headless client this is the recommended path, and the guide and the example use it. Memory alone is the fallback: when the storage is unavailable or refuses a write, and when the integrator turns the storage off. Never `localStorage`, never a cookie: with a shared storage two tabs would share one session, and a session has one open stream. The client stores only what it needs to continue: the token, its expiry, the limits, the conversation id and its scope. The guide states the limits of the choice: the storage is per tab and is erased when the tab closes. The widget does not change and keeps its token in memory.
3. **The site stores the messages it shows.** There is no endpoint that returns a conversation's history, and this task adds none. The service keeps the context; the page keeps what it displays if it wants to show it again after a navigation. The reference example shows how.
4. **Consent: `docs/06` §10 stays neutral on the conclusion and exact on the facts.** It no longer says that the token "needs no consent banner" once storage is involved. It says what is stored, why and for how long; that the rule on terminal storage (ePrivacy article 5(3), article 82 of the French loi Informatique et Libertés) covers `sessionStorage`; that the exemption for storage strictly necessary to a service the user asked for exists, with the CNIL's examples; that the integrator, as controller, concludes for their own site; and that mentioning the storage in the privacy page is recommended. The research of 2026-11-16 found the token and the conversation id close to the authorities' examples of exempt storage, and the stored text of the messages less directly covered: no source rules on that case. Sources read by that research:
   - CNIL, guidelines on cookies and other trackers (2020), §2: `https://www.cnil.fr/sites/default/files/atoms/files/lignes_directrices_de_la_cnil_sur_les_cookies_et_autres_traceurs.pdf`
   - CNIL, exempt trackers: `https://www.cnil.fr/fr/cookies-et-autres-traceurs/que-dit-la-loi`
   - CNIL, recommendation (2020), §49, on informing users of exempt trackers: `https://www.cnil.fr/sites/default/files/atoms/files/recommandation-cookies-et-autres-traceurs.pdf`
   - EDPB, Guidelines 2/2023 on the technical scope of article 5(3), version 2.0 adopted 2024-10-07: `https://www.edpb.europa.eu/system/files/documents/2024-10/edpb_guidelines_202302_technical_scope_art_53_eprivacydirective_v2_en_0.pdf`
   - Article 29 Working Party, Opinion 04/2012 on the cookie consent exemption, §3.1 to §3.3: `https://ec.europa.eu/justice/article-29/documentation/opinion-recommendation/files/2012/wp194_en.pdf`
   - Article 82: `https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000037813978/2026-02-27`

   Check a source before citing it in `docs/`.
5. **The official AI disclosure is the widget's short text,** `panel.disclosure` of `docs/08` §8: "AI assistant. Answers may contain mistakes." and "Assistant IA. Les réponses peuvent contenir des erreurs." `docs/06` §10.1 is aligned on it and the client exports it in both languages. The widget's copy does not change. A site may say more next to it.
6. **How rules 1 and 13 read outside the widget (the substance of D22).** Askfolio documents the rules clearly and guarantees what its own code can; what the integrator's interface does is the integrator's responsibility, and nothing in the service or the client checks it.
   - Rule 1. The client guarantees: loading it makes no request and cannot break the page; failures come back as results, never as unhandled exceptions; it reports the service's state (available, unavailable, budget exhausted). The integrator's duty: serve the client file from their own site, never from the service; hide or disable their chat interface when the service is unavailable; make no content of the page depend on the chat.
   - Rule 13. The widget still always shows the disclosure. The client exports the official text and refuses a job-offer report that has no `disclaimer`. Showing the disclosure permanently is the integrator's duty, stated as such in the guide. This matches `docs/06` §10, which already makes the integrator responsible for displaying the notices.
7. **`askfolio guide headless` is in scope.**
8. **What task 45's review left.** The `turnstile.ts` item is fixed here, with its test: the module moves to the client. The two `element.ts` items stay out, because criterion 1 allows no change of the widget's behaviour; they become a follow-up task file, written with this task's execution notes.
9. **Paid calls.** The owner authorises the real turns of the validation run of criterion 4. Hitting a spending ceiling means something is wrong: stop and find out why, never work around it.
10. **Branch, pushes and merge.** Work is committed on `backlog/44-headless-client` and that branch is pushed to GitHub after each slice, as a backup. `dev` receives the merge only after the owner's final validation.

Left outside this task by the same research: no position of the CNIL on Turnstile was found; Cloudflare calls its signals strictly necessary, which is its own statement, and its pre-clearance option, when enabled, sets a `cf_clearance` cookie. This concerns the widget in production as much as the headless client.
## The owner's portfolio
The portfolio is an independent project and one client of Askfolio among others (the owner's decision, 2026-11-06). Nothing here depends on it. As with the widget's guide, this client's guide is validated by an agent on any site, and the portfolio's migration is the portfolio's own worksite.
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
- **Left by task 45's review, in the modules this task moves:** a controller destroyed while the Turnstile script loads can still render a child (`turnstile.ts`: check after the await); with no controller, each attribute change logs the missing `service-url` error again (`element.ts`); no widget test removes `service-url` while connected.
## Execution notes

### Slice 1: decision record and specification (2026-11-16)

Documentation only; no code, no test, no `docs/14`, no change to `docs/07`, `docs/08`, `docs/13` or the widget's copy.

- `docs/11` gains §3 "Headless client (after V1)", committed first, before the architecture describes it; Backlog and Rejected ideas become §4 and §5 (task 33's file cites the old §3 for the agentic writer: historical, left).
- `docs/decisions/D22-headless-client-next-to-the-widget.md` amends D13 (status "accepted, amended by D22", index row): the two options, option B as the shape (A, C and a sixth package rejected), rules 1 and 13 outside the widget (decision 6), the client's session in `sessionStorage` with memory as the fallback, the widget unchanged (decisions 2 and 3), what the integrator owns, events without text a widget property only.
- `docs/02`: §1 property 1, the Integrator, a new glossary row "Headless client" (a choice: the document fixes the vocabulary), a paragraph in §3.1, §13 rows for `docs/13` and `docs/14` (the latter written in a later slice). S98 (b) applied in §3.1 and recorded as answered in `00-spec-feedback.md`; its other sub-items stay open. §11 principle 1 ("Static first") was already client-neutral and is unchanged.
- `docs/03`: §4.2 client storage worded for any client (widget in memory; headless client in `sessionStorage`, memory fallback; never `localStorage` or cookies; what a page load does in each case); "widgets recover" and §4.3 step 1 made client-neutral; §11 retry policy fixed as `docs/08` §5 items 5 and 6 have it, for chat and job-offer, with a sentence on why the conversation id is dropped.
- `docs/06` §10: item 1 carries `panel.disclosure` in both languages and says who shows it in each option; the closing paragraph rewritten as decision 4 asks, neutral on the conclusion, citing only sources opened and checked. §4.3 unchanged (still true).
- `AGENTS.md` rules 1 and 13 cover the headless client's own guarantees and point to the integrator's duty in D22; nothing removed from either rule.

Sources checked before citing (downloaded and read on 2026-11-16): the CNIL guidelines (deliberation 2020-091: local storage named in article 1 §13 and §14; the exemption in article 5 §46 to §49; the task file's "§2" is the guidelines' object, not where these facts are), the CNIL page "que dit la loi" (article 82 transposes article 5(3); exempt examples), the CNIL recommendation (deliberation 2020-092, §49), EDPB Guidelines 2/2023 v2.0 (§37: no minimum duration; §38 also counts RAM as a storage medium, so `docs/06` says the widget writes nothing to the browser's storage rather than nothing to the device), Article 29 WP Opinion 04/2012 §3.1 and §3.2. Légifrance (article 82) answered with a bot challenge and could not be opened: article 82 is cited through the CNIL texts, with no Légifrance link.

Left, outside this slice's list: `docs/13` §4.4 still says the session token "needs no consent banner" (true of the widget's memory-only token as a statement in the widget's guide, but no longer how `docs/06` §10 puts it); `docs/01` defines the Integrator as embedding the widget; `docs/11` §1.5 (V1 checklist) still says the widget is distributed on npm and as a release asset; `docs/06` §10 item 3 says the privacy notice is "linked from the widget" and T11 names only the widget's sanitiser; `AGENTS.md` "What this repository is" names only the web component.

Verification: `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test'` passes (Biome 455 files; shared 312, state 273, widget 245, cli 755, service 819 tests).

Review of slice 1 (an independent reviewer, 2026-11-16; the supervisor arbitrated): nothing blocking. It confirmed that D22 states the owner's decisions faithfully, that rules 1 and 13 keep the widget's guarantees, that the corrected retry rule of `docs/03` §11 matches the service's admission and the widget's code, that both disclosure strings equal `panel.disclosure`, and that the five sources of `docs/06` §10 open and support the sentences they are attached to.

- Finding, accepted, fixed in the guide slice: `docs/13` §4.4 still concludes that the token "needs no consent banner", which `docs/06` §10 now leaves to the integrator; memory alone does not establish an exemption (EDPB Guidelines 2/2023 §38 counts RAM as a storage medium). The guide slice aligns §4.4 on `docs/06` §10.
- The other statements left by the slice are taken in the guide slice where they become false with two integration options (`docs/01` Integrator, `docs/06` §10 intro and item 3 and T11, `AGENTS.md` "What this repository is", reading list and layout), and stay as they are where they belong to V1's checklist (`docs/11` §1.5 and §1.7).

The owner approved D22 on 2026-11-16, after the review of slice 1.

### The client's API draft (2026-11-16)

`working_docs/backlog/44-client-api-draft.md`, written by a design agent before any code: the public declarations of `askfolio-client.js` and `askfolio-markdown.js`, a usage example, the extraction, build and test plans. It is the draft the owner reviews; once approved, its substance goes to `docs/14` and to the code, and the draft is removed with the task.

Review of the draft (an independent reviewer; the supervisor arbitrated). The reviewer walked the five transcripts of `docs/03` §8.4 and the refusal, expiry and storage cases against the declarations and found the surface and the extraction plan sound. Nine findings, all accepted and corrected in the draft by the supervisor, none rejected:

- A turn dropped or stopped after its final text may already be saved: the service persists the turn after the `message` write and before `done` (`packages/service/src/chat/turn.ts`, checked). The comments of `dropped` and `stop()` now say so. `docs/03` §5 and §8.1 state "not saved" without that boundary; the guide slice adds it.
- The usage example: a pending animation frame could draw a prefix over the failure notice; the input was cleared when the answer arrived, erasing what the visitor typed meanwhile, and a second submission drew bubbles before learning `busy`; an `error` inside the stream hid the whole chat; a PDF the service refused (`413`, `415`, `422`) was offered for an unchanged resend. The example is rewritten; the guide's example keeps these four points.
- Comments: quota is spent by an admitted request, not by every request (`docs/03` §2.1); what each method does after `destroy()`; the form field is `file` and `offer.pdf` is its file name; a failing judge gives a refusal, not an `error` event.
- The two questions the draft leaves to the owner: sizes of the new files printed and not checked against a threshold (the reviewer agrees; the first sizes are recorded as a baseline); public types that restate shared shapes, kept equal by a compile-time test (the reviewer accepts it as a narrow, explicit exception, and asks that the convention of `AGENTS.md` name it).

The owner approved the client's API on 2026-11-16, as the draft stands after its review: its general shape (two files, results that never throw, `onText` giving the whole text, no interface state in the client), its built-in behaviours (`sessionStorage` by default, one turn at a time with `busy`, `stop()` and its documented limits, one automatic resend, Turnstile in a container the page gives, the exported disclosure, `newConversation()`, `forget()`, `destroy()`), and the exception to the "Shared contracts" convention of `AGENTS.md`: the client's public declarations restate the shared shapes they expose, kept identical by a compile-time equality test, and the convention names that exception (written with the client's code). The supervisor's decision, told to the owner: the sizes of the two new files are printed by every build and checked against no threshold for now; the widget's size check does not change.

### Slice 2: the transport as client modules (2026-11-16)

Steps 1 to 4 of the draft's §4.3, one commit each, the widget's suite green after each. No `docs/` change, no build script, no `package.json` change; `storage.ts`, `client.ts` and `markdown-entry.ts` are the next slice's.

- `turnstile.ts`: `new TurnstileChallenge(parent: () => Element | null, { slot, theme, size, appearance })`; it appends and removes only its own child, passes only the options it was given, and `token(siteKey, signal)` resolves to a token or `{ reason: "script" | "challenge" | "container" }`. Task 45's item is fixed: a generation counter, incremented by `remove()`, and the signal are checked after the script loads, so a challenge removed or aborted meanwhile resolves to `challenge` without rendering. Its tests fail without the fix (checked by disabling it), including one through the element removed from the page while the script loads.
- `session.ts`: `new Session(serviceUrl, signal, tokens: TokenSource, fetcher?)`; the Turnstile failure carries `reason`; `expiresAt` kept (null when unreadable); `snapshot()`, `restore(saved)` and a settable `onChange`. The response guard is unchanged.
- `upload.ts`: `checkPdf` and `checkOfferText` return an `OfferProblem` (code and limit); the `chat-view.ts` import is gone; `offerBody` takes a `Blob`, the part still `new File([blob], "offer.pdf", { type: "application/pdf" })`. `megabytes` and the new `offerLabel` live in `job-offer-view.ts`.
- `stream.ts`: `StreamEnd` is `done | aborted | stalled | closed | invalid`, with `isDropped`; `post` and `postJson` take an optional `fetcher`, called as a plain function. `health.ts`: an optional `fetcher` (fourth parameter) and `reason`.
- New `resend.ts` (`resendPlan`), `disclosure.ts` (`AI_DISCLOSURE`), `service-url.ts` (`readServiceUrl`, moved unchanged); `lifecycle.ts`, `i18n.ts` and `attributes.ts` use them. Each client module says in its header that it imports only client modules and zod-free values of `@askfolio/shared` and touches no DOM at import time; `client-boundary.test.ts` checks the imports and imports the eight modules under Node.

Choices where the draft was silent or differs:

- `checkPdf` takes a `Blob` too (the draft: only `offerBody`), reading the name only when there is one, so the client can check `{ pdf: Blob }`; for a `File` nothing changes. `OfferProblem` is a union whose `limit` is null only for `offer_pdf_type`.
- `token()` also resolves to `challenge` when the signal aborts while the challenge is shown. In the widget the signal aborts only in `destroy()`, right before `remove()`, which resolved it the same way already.
- `onChange` is called after a creation (with the snapshot, or null when the expiry is unreadable) and after `discard()` (null); not by `restore()` or `destroy()`, so the client's `destroy()` can keep the storage.
- With `snapshot: null`, health keeps the answer's site key in its result, as it did; the old comment said null. The widget's synthesized result on a `503 service_unavailable` carries `reason: "http_status"`.
- `resendPlan` tests the code `unauthorized`, as the widget did, rather than the status 401.

Size of `dist/askfolio-chat.js` gzipped: 36151 bytes before, 36748 after (+597; per step: Turnstile +163, upload +100, stream, health and session +251, step 4 +83). The draft's estimate, under 200 bytes, was low: part of it is code the widget bundles without calling (`Session.snapshot`, `restore`, `onChange`). One file, no zod. Entry appended to `size-budget.json`.

Existing test files: none changed (`git diff --stat 5754ed3..HEAD -- packages/widget/test` lists six new files only). New: `turnstile`, `upload`, `transport`, `session-state`, `resend`, `client-boundary` (44 tests).

Verification: `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'` passes (Biome 464 files; shared 312, state 273, widget 289, cli 755, service 819 tests; the widget's build prints 36748 bytes against the new threshold).

For the next slice: `restore()` trusts its input, so `storage.ts` validates the entry as the response guard does, plus the expiry margin. A `getToken` option becomes a `TokenSource` whose null is `{ reason: "challenge" }` and whose `remove()` does nothing. `Session.create` still takes the `watch` callback (a no-op for the client). `StreamEnd` `invalid` is the public `invalid_event`. `client-boundary.test.ts` lists the eight modules: add `storage` when it exists.

Review of slice 2 (an independent reviewer, 2026-11-17; the supervisor arbitrated): no unintended change of the widget's behaviour and nothing to fix. The reviewer compared old and new code path by path (the Turnstile child and its `slot`, script failure, challenge error, reset, removal; the shared session creation; the `401` and `404` resends through `resendPlan` for chat and job offers; the stream ends regrouped by `isDropped`; the offer problems mapped back to the same labels, parameters and fields; request bodies and headers), checked the client boundary of the eight modules, confirmed that no existing test file changed, and ran the full check (2448 tests, the no-zod assertion, 36748 bytes).

- Noted, taken in the next slice: three cases the reviewer probed by hand and found correct have no committed test: `token()`, then `remove()`, then a new `token()` while the script loads; concurrent `Session.create` calls sharing one request; a global `fetch` replaced after import being the one used.
- The size entry is accurate (+597 bytes, 1.65 %). The session members the widget bundles without calling are a small part of it; no restructuring to remove them.

### Slice 3: the client, its storage, the Markdown entry and the build (2026-11-17)

Steps 5 to 7 of the draft's §4.3. No `docs/` change, no `element.ts` change, no change to the widget's behaviour or to a test file older than slice 2 (`client-boundary.test.ts`, from slice 2, gains `storage` and `client`). The widget imports none of `client.ts`, `storage.ts`, `markdown-entry.ts` (now a test).

- `storage.ts`: the entry `askfolio:session:<serviceUrl>` `{ v: 1, token, expiresAt, limits, conversation }`, in `sessionStorage` (looked up on first need, inside `try`) or the given store; validated as the session guard does (token 1..256 characters, eight non-negative integer limits, a readable expiry, a conversation `null` or `{ id, scope }` with a valid scope), plus the expiry: within `CLIENT_SESSION_RESTORE_MARGIN_MS` (60 s, new in `@askfolio/shared` `limits.ts`, rule 11) it is removed. A storage absent, throwing on read or refusing a write switches to memory for the page's life after one removal attempt.
- `client.ts`: every public type of the draft's §1.1 and `AskfolioClient`, `messageLength`, `offerTextLength`, `AI_DISCLOSURE`, `OFFER_DISCLAIMER`, `TURNSTILE_ACTION`. `getToken` is wrapped as a `TokenSource` (null, empty, thrown or still pending when the signal aborts: `challenge`; `remove()` does nothing). The turn follows the widget's `#runTurn`/`#readTurn`: one session attempt shared by `connect()` and the sends (health first when no site key is known), `resendPlan` for the one resend, `onText` with the whole text and the final `message` at its event, `isDropped` for drops.
- `markdown-entry.ts`: `renderMarkdown(markdown, { document })` over `markdown.ts` (unchanged) with `copyButton: null`.
- Build: `scripts/build.mjs` (three Vite builds from `vite.config.ts`; the widget's unchanged, the two others override only the entry, the file name and `emptyOutDir`), `scripts/build-types.mjs` with `tsconfig.types.json` (tsc emits into `os.tmpdir()`; the build fails on an `import`, an `export … from`, an `import()` type or a reference directive), `check-size.mjs --report`; `package.json` `build` and `exports` as the draft's §5.5. `AGENTS.md` "Shared contracts" names the exception and its test.
- `vite.config.ts` gains `ssr.resolve.conditions` with `askfolio-source`, as the four other packages have: the widget's tests in the Node environment resolved `@askfolio/shared` to its `dist/`, stale here (the new constant was missing). The browser build is unchanged.

Choices where the draft was silent or differs (none changes the approved surface; the shipped `.d.ts` was compared with the draft's §1 at the type level: every type, the class's public members, the functions, the constants and the export list are identical, and each draft comment is in the shipped file word for word):

- The four getters ship as `get busy(): boolean;` where the draft wrote `readonly busy: boolean;`: the same type for a consumer (both read-only). `InputCode`'s per-member line comments, which `tsc` drops from a union, are a list in the type's doc comment.
- A session is trusted until the service refuses it; its expiry is compared with the visitor's clock only at restore. An in-page check was tried and removed: with a clock hours ahead (a common dual-boot offset), it would drop every new session, and the conversation, at each send.
- Every `401` drops the session (with the conversation, which belongs to it), the last one too, so `session` is null afterwards and the next send renews at once; a job offer's `401` drops the conversation for the same reason.
- A session response whose `expiresAt` cannot be read is refused by the client as `http`/`internal_error` (status 201): it could be neither stored nor shown as `SessionInfo`. The widget still accepts it.
- `health()` after `destroy()` (and when `destroy()` interrupts it) says `unavailable` with `reason: null`: the approved union has no reason for it.
- `newConversation()` and `forget()` do nothing after `destroy()` ("inert"). A session whose creation was under way when `forget()` was called is discarded. `newConversation()` during a turn: the turn's `Answer.conversationId` is returned but not kept as `conversation`.
- A chat stream that reaches `done` without `message`, a job-offer stream with neither `result` nor `message`, or a `done` with `status: "error"` and no `error` event: `stream`/`internal_error`. An unexpected internal exception (none is reachable in the tests) is logged and returned as `network`. A callback that returns a rejected promise is logged, as one that throws.
- `sendOffer` takes the turn before its checks (they read the file), so a second send during the check is `busy`. An invalid `storage` option means memory, logged; a `turnstile` option with neither field fails every session with `container`, logged.
- The stored conversation id is checked as a non-empty string of at most 64 characters, not with the shared `ConversationId` regular expression, which is a zod schema.
- The draft's usage example (§2) is changed, and `client-example.test.ts` runs it, read from the draft, against the built files in happy-dom: with a stream dropped before the next animation frame, `cancelAnimationFrame` dropped the last streamed text, so the answer bubble stayed empty above the notice, contrary to its comment. It now draws the pending text before the notice (`draw?.()`). When `docs/14` takes the example over, point `EXAMPLE_SOURCE` at it.

The draft's **[assumed]** statements: merging the overrides into `vite.config.ts` works (checked; `lib.formats` is not overridden, since Vite's `mergeConfig` concatenates arrays); each separate build gives one file (checked; a multi-entry build was not tried); the widget's size moves by under 200 bytes (this slice: 0). Not verifiable without a browser, and not verified: "Duplicate tab" copying `sessionStorage`, and "Illegal invocation" for a detached `fetch` (the modules call it as a plain function since slice 2). Re-run: the type-equality test fails on a deliberate drift (a `Limits` field removed; a `Progress` tool removed).

For the guide: Node 26 has a global `sessionStorage` (process memory), so `"session"` works there without an injected store; Node sends no `Origin` (`client-build.test.ts` runs a full turn from the built file under Node and checks it); `renderMarkdown` throws a `TypeError` without a document, as declared; the `dev` script still builds the widget alone and empties `dist/`.

Sizes gzipped: `askfolio-chat.js` 36748 bytes (unchanged, no `size-budget.json` entry), `askfolio-client.js` 9604, `askfolio-markdown.js` 16405 (the first baseline of the two, printed by every build, checked against no threshold).

Tests (85 new in the widget, 374 in all): criterion 2 in `client-build.test.ts` ("hold no zod, no custom element, no Shadow DOM and no import", "import under Node without a DOM, a request or a storage access; a full turn runs there", and the declarations: self-contained, the approved names); criterion 3 in `client-transcripts.test.ts` (the five transcripts, "cut before `done`: dropped/closed, after the final onText was delivered", "a switch to buffered mode mid-turn: the final message replaces the streamed prefix", the stall, an unknown event, `error` then `done`, a report without `disclaimer`); `client.test.ts` (resend, storage, concurrency, `stop()`, `destroy()`, Turnstile through `getToken`, health, input checks, job offers, rule 1, the texts); `client-dom.test.ts` (Turnstile in a container, `sessionStorage` in a page); `client-transport.test.ts` (the three cases of slice 2's review); `client-types.test.ts`; `markdown-entry.test.ts`; `client-example.test.ts`.

Verification: `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'` passes (Biome 479 files; shared 312, state 273, widget 374, cli 755, service 819 tests; the build prints the three sizes above and writes both declarations, self-contained).

Review of slice 3 (an independent reviewer, 2026-11-17; the supervisor arbitrated). The reviewer found the turn logic sound (the final `message` replacing what streamed, a stream ending before `done` refused, one resend in all, the conversation dropped before the resend, no retry of a first-turn `404`, message and offer sends exclusive, storage failures falling back to memory), compared the shipped declarations with the approved surface at compile time (identical, self-contained), confirmed the widget untouched (36748 bytes, no import of the three new modules, no assertion weakened) and ran the full check (2533 tests). It judged each departure listed in the slice's notes sound. Four findings, reproduced against the built bundle, all accepted and fixed in `dce0102` and `0c8c0f8`:

- `forget()` during the first health check let the forgotten attempt create and store a session. Each creation now has its own abort signal, which `forget()` and `destroy()` abort, checked after health and after the session request.
- `forget()` left a pending `getToken` blocking the next send, for ever if it never settled. `forget()` now aborts the attempt, releases whoever waited on it with `aborted`, and replaces the `Session`, so the next `connect()` or send starts a new attempt at once. `stop()` still keeps a session being created.
- A rejected promise of another realm returned by a page callback escaped the guard (`instanceof Promise`). Any thenable now gets a rejection handler.
- The comment of `Answer.conversationId` was false after a mid-turn `newConversation()` or `forget()`; it is qualified, in the code and in the draft.

The fix adds ten tests, seven of which fail on the previous code, and the sequences the reviewer named as untested (forget during the session request, a storage write failing after a completed turn, an unparseable `expiresAt`, `done` with status `error` and no `error` event). Two consequences of the fix, accepted: in container mode a `connect()` waiting when `forget()` is called now resolves to `aborted` instead of `turnstile`/`challenge` (one assertion of this slice's own `client-dom.test.ts` changed for it), and after `forget()` `client.limits` gives the service's defaults until the next session. The supervisor read the fix's diff and did not ask for a second independent review: the reviewer's own probe scripts, run on the new bundle, show the three defects gone. Sizes after the fix: widget 36748 bytes (unchanged), client 9690, Markdown 16405.

### Slice 4: the guide, the reference example, `askfolio guide headless`, the corrections (2026-11-17)

No change to the client's code or to the widget. No defect of the client found.

- `docs/14-headless-client.md`, modelled on `docs/13`: the option fork, placeholders, the path and its rules, then 1 the service and the origin (pointing to `docs/13` §1.1 to 1.3), 2 the client files and their pin, 3 the interface (where things go, the example, how it works with the error table, topics and project ids, frameworks), 4 what the site owns (disclosure and disclaimer, safe rendering, rule 1, accessibility, notices, storage and the privacy page), 5 behaviour to know, 6 CSP and origins, 7 the checks with the degraded states and a failure table, 8 stop points (one new: consent for the storage), 9 production, 10 the API reference. About 420 lines of prose before the example (560 lines) and the declarations (420 lines).
- The reference example is `examples/portfolio-demo/headless/` (`index.html`, `askfolio-assistant.js`, `askfolio-assistant.css`), served by the demo's existing `serve.mjs` at `http://localhost:5173/headless/` (the origin the development service already allows); `prepare-assets.mjs` also copies the client files into `assets/`. No new workspace project, no compose change (the compose `demo` service serves the folder as it is).
- Kept from the draft's example: the four corrections of its review (a late frame drawn before any notice, the field cleared at sending, the chat not hidden on an error inside the stream, a refused PDF dropped) and `draw?.()`. Added: topic buttons, the page log tied to `client.conversation.id`, `onConversationExpired` as a note before the new answer, the notices with the contact link, `rate_limited` split on `retryAfter` (5 s or less: a stream still closing, no contact link), the budget notice at load, health re-checked on a topic button once the blocked time has passed, inline offer checks, the report through `textContent`, the live region, `aria-busy`, Enter and Shift+Enter, focus.
- Drift: `client-example.test.ts` reads the markup and the script from `docs/14` §3.2 (no longer from the draft), runs them against the built bundles, and checks that the three blocks equal the reference example's files byte for byte; `client-build.test.ts` checks that `docs/14` §10 equals the emitted `.d.ts` files byte for byte; `headless-guide.test.ts` checks the guide's texts, storage key, CSP host and timings against the code; the CLI's `guide.test.ts` checks `askfolio guide headless`, the guide's headings, stop points, pointers to `docs/13` and the absence of owner values. To change the example: edit the reference files, format them, then copy them into the guide.
- `askfolio guide headless`: `embed-guide.mjs`, `guide.ts` (`HEADLESS_GUIDE_URL`, `HEADLESS_TOPIC`), `main.ts` (usage `askfolio guide [integration | headless]`, the unknown-topic error names both), `docs/07` §2.11, the comments of `.gitignore` and the CLI's global setup.
- Corrections: `docs/13` gets the fork at its top, and §4.4 states the widget's facts and leaves the consent conclusion to the owner, as `docs/06` §10 does; `docs/03` §5 and §8.1 state that a turn is saved after `message` and before `done`; `docs/01` (the Integrator), `docs/06` §10 (introduction, item 3) and T11, `AGENTS.md` (top pointer, "What this repository is", reading list, layout), `README.md` (opening, integration, documents, layout), `docs/08` (a pointer in its introduction, one bullet in §12 on the two new files' printed sizes), `docs/12` §12's portfolio integration line. `docs/02` §13's row for `docs/14` matches and is unchanged. `docs/11` §1.5 and §1.7 left as they are. `00-spec-feedback.md`: S99 (answered).

Choices the brief left open: the guide's example is three files (markup, stylesheet, script) rather than one inline script, so a CSP needs no hash; it is a non-modal section, so it needs no focus trap (the guide states what a modal would need); an `unavailable` health at load hides everything, a `budget_exhausted` one shows the chat disabled with its notice; the topic buttons are `data-askfolio-scope` and `data-askfolio-draft`, outside the compared markup, so the reference example can name the demo's ids; the client's `size: "flexible"`, default appearance (visible with the test keys); the guide's API reference is the emitted `.d.ts` verbatim, comments citing `docs/03` included (the guide says so), and the CLI test tolerates the declarations' example URL `askfolio-jane.fly.dev`.

Run for real (2026-11-17): the local service (`docker compose`, test keys, the owner's local snapshot) and `serve.mjs`. The T3 browser could not start on this host (AppArmor) and headless Firefox did not produce a screenshot, so no real browser ran the page and no real Turnstile challenge was shown. Instead a Node script ran the guide's script under happy-dom against the real service, with only Turnstile faked (the dummy token of the test keys) and an `Origin` header added: health and the page shown; one turn in `profile`, `all` and `project:checkout-surge` (streamed answers, dividers, sources); a page load that restored the log and the session with no new session request; one pasted job offer with its report, disclaimer first. Four paid operations, no limit hit. Free degraded states, each with `.env` restored afterwards: the service stopped at load (all hidden), the service stopped after load (the network note), `ASKFOLIO_DAILY_BUDGET_USD=0` (health says `exhausted` at once: the budget notice, Send disabled), `ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR=1` (a second session refused: the limit notice). Reasoned only: the visual layout, a real Turnstile in a container outside a Shadow DOM, CSP behaviour, the stop-then-send `429` (left out of the guide's checks), the conversation-expired check after a restart (covered by the example test with a `404`).

For the closing: the follow-up task file for task 45's two `element.ts` items (decision 8) is not written by this slice.

Verification: `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'` passes (Biome 483 files; shared 312, state 273, widget 394, cli 764, service 819 tests; sizes 36748, 9690 and 16405 bytes gzipped, unchanged).

Review of slice 4 (an independent reviewer, 2026-11-17; the supervisor arbitrated). The reviewer found the guide's core sound: the comparisons between the guide, the reference example and the emitted declarations use separate files and cannot pass vacuously; the CLI topic, its usage and its unknown-topic error are covered; the save boundary added to `docs/03` matches `turn.ts`; rendering uses the Markdown fragment or text nodes only; the storage wording stays neutral on consent. It ran the full check (2562 tests) and probed the static server (no traversal, no git-ignored material served). Six findings, all accepted, fixed in `9567988`:

- Removing the contact link, as the guide proposes, made `block()` throw: the chat showed with Send enabled and no handler registered. The link is optional in the code; the same audit found the job-offer form to be a second such trap, now optional too, and §3.2 lists exactly what a site may remove.
- A page with no topic button never left an unavailable or budget notice: `health()` is now asked again when the focus enters the chat once the notice's time has passed.
- A finished analysis erased an offer typed meanwhile: only what was sent is cleared.
- Offer errors found before sending were not announced: they go through the live region, and both fields point to the error.
- The disclosure could scroll out of view while a report was read: it is sticky at the top of the chat, and §4.1 says what the example does.
- §4.1 promised the report's disclaimer in the offer's language: French for a French offer, English otherwise.

The same agent then ran the reference example in a real browser for the first time (headless Brave driven through its debugging port; the T3 browser cannot start on this host), against the local service with the test keys: three chat turns and one job offer, no limit hit. Seen there: the module loading with no service and no exception; Cloudflare's real Turnstile rendering in its container and a session created; a streamed turn; a reload keeping the session and the log with no new session request; the disclosure staying in view at desktop and phone sizes; the Content Security Policy of §6 with `default-src 'self'` blocking nothing; the unavailable and budget notices. The supervisor looked at the screenshots. Three defects the browser showed in the example were fixed in `6d26b84` (the live region read the sources after the answer; the log was never scrolled; a favicon 404 failed the guide's first check), and the guide gained two facts (the challenge follows the browser's language; with the test keys Turnstile passes even in a hidden container, so the local checks cannot catch one). Not reached: the browser's "Duplicate tab", the rate-limited and conversation-expired states in the browser, recovery from a notice in the browser (covered by tests), a real phone. No defect of the client was found.

### Slice 5: the guide alone, on another site (2026-11-17)

Acceptance criterion 4. The supervisor made a small static site outside the repository (four HTML pages, one stylesheet, a sticky header, full page loads, its own git repository) and gave a fresh agent the request "build this portfolio's own chat interface on Askfolio's headless client", the path of the checkout and the command `askfolio guide headless`, with one rule: use only the guide and what the guide sends you to, and log every place where it left you to guess. The agent was also told what the guide cannot know about this machine: the human is absent (stop points are logged, not waited on), headless Brave is driven through its debugging port, real turns cost money.

Result: the guide was enough. The agent reports that it never opened Askfolio's source, `docs/`, tests or examples; the only files of the checkout it read are those the guides send the reader to (`snapshot/manifest.json`, single lines of `.env`, the `dist` listing, versions). In headless Brave, against the local service with the test keys, it obtained, with a screenshot each: one chat turn in `profile`, in `all` and in `project:checkout-surge`; one job-offer analysis, the disclaimer first, after the two free inline errors; the service unavailable at load and during a visit, the budget exhausted, a refused session (`429`); the disclosure, the job-offer disclaimer and the privacy notice displayed (the contact link left out, an open stop point); the conversation redrawn on another page of the site with no new session request. Four paid calls (three chat turns, one job offer), no limit hit other than those set on purpose. The supervisor looked at the screenshots, checked that `.env` was byte-identical to its state before the run and that the service was stopped. The site's work is committed in the fixture only; nothing of it enters this repository.

Not run by the agent: the conversation-expired check (a paid call), the always-fail Turnstile keys, the Stop button. They are covered by tests, not by this run.

The guide's defects the run found, all accepted and fixed in `8e06863`:

- The rate-limit recipe of section 7 gave a false failure: after the restart the tab already open still held its stored session, so the "second" tab opened the hour's first session. The recipe uses two tabs opened after the restart, and a sentence above the table states the trap for every recipe.
- Nothing had the reader check whose content the service holds: the fixture belonged to one name and the snapshot to another, and the first answer spoke for the wrong person. Section 1 compares `owner.name` of the manifest with the site's owner, and a mismatch is a new stop point (pinned by the CLI's guide test).
- No topic button for `all` and no way back to it once another topic was chosen: section 3.4 shows one and says why.
- What the notices show while the contact address is an open stop point: without the link, and that is the expected result of the checks.
- After a refused session, Cloudflare's widget stayed under the limit notice saying "Success": the example hides the challenge's container while a blocking notice shows, with a test of the whole sequence.
- Smaller points: check 1 speaks of errors from the chat's files and requests; `top` of the sticky disclosure is the header's full height, fixed or sticky; a plain HTML site has no layout, so the markup goes on each page; the label of `all`; what job description will do for check 5.

### Closing (2026-11-17)

- The API draft, `working_docs/backlog/44-client-api-draft.md`, is removed with this commit: its declarations ship in `dist/` and are printed verbatim in `docs/14` §10, its example is `docs/14` §3.2, and its plans are in the code and in the notes above. It stays in the branch's history (last version at `0c8c0f8`).
- The two `element.ts` items of task 45's review (decision 8) are task `45a-missing-service-url-logs-once.md`, status `todo`.
- Acceptance criteria. 1: the widget's existing tests pass and none of its existing test files changed; its size went from 36151 to 36748 bytes gzipped, with its entry in `size-budget.json`; the one intended change of behaviour is the Turnstile fix left by task 45's review. 2: `client-build.test.ts` (no zod, no custom element, no import, a turn run under Node from the built file). 3: `client-transcripts.test.ts` (the five transcripts of `docs/03` §8.4, a cut before `done`, a mid-turn switch whose final text does not start with what streamed). 4: slice 5 above. 5: `docs/14` §4.
- Sizes, gzipped: `askfolio-chat.js` 36748 bytes, `askfolio-client.js` 9690, `askfolio-markdown.js` 16405.
- Each slice was reviewed by an independent reviewer and arbitrated by the supervisor, as recorded above: 20 findings in all (1 on slice 1, 9 on the API draft, none on slice 2, 4 on slice 3, 6 on slice 4), every one accepted and fixed, none rejected.
- Follow-ups outside this task: the full state machine (option C), if the owner's integration shows the duplication (D22); publication (S39); what the CNIL research left about Turnstile (the note under the owner's decisions); a real phone and the browser's "Duplicate tab" were not tried.

The owner validated the task on 2026-11-17, after the closing summary (what is delivered, how it was verified, what was not verified, the follow-ups), and asked for the merge into `dev` and its push.
