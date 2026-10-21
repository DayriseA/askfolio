# 18 — Widget core: element, session, chat stream
**Status:** todo
**Depends on:** 16
**Human required:** no
**Size:** L
## Goal
`@askfolio/widget` builds `dist/askfolio-chat.js`, one ES module defining `<askfolio-chat>` with an open Shadow DOM: attributes, the `open`/`close`/`state` API, DOM events without message text, the health-driven lifecycle and states, lazy Turnstile inside the shadow root through a slot, in-memory session handling, the fetch-based SSE client for chat with streaming and buffered progress, sanitised markdown, sources, the full FR/EN copy table, theming, and a build-time size budget. Tested with a mocked `fetch` replaying the transcripts of `docs/03-api-contract.md` §8.4.
## Governing documents
- `docs/08-widget.md` §1-§9, §10 (disclosure and sources), §12 (size budget), §13 (theming), §15 (automated tests)
- `docs/03-api-contract.md` §4.1 (limits), §4.3 (Turnstile flow), §8 (SSE client rules: no `EventSource`, no reconnection, 45 s stall), §9 (health), §11 (client retry policy)
- `docs/02-architecture.md` §3.1
- `docs/06-security-and-abuse.md` T11, §10.1 (AI disclosure)
- `AGENTS.md` rules 1 and 13
- `00-spec-feedback.md` S09 (bundler, DOM test environment, markdown libraries), S21 (disclosure wording), S42 (unspecified behaviours)
## Scope
### In
- Element registration guarded by `customElements.get`; attributes `service-url` (missing → render nothing, one console error), `scope` (invalid → `all` with a warning), `lang` (`fr` if `document.documentElement.lang` starts with `fr`, else `en`), `contact-url`, `privacy-url`, `no-launcher`, `hide-when-unavailable`; observed attribute changes as §2.
- Lifecycle §5: health with 5 s timeout on connect (nothing visible until resolved), mapping to `unavailable` / `budget-exhausted` / `idle`, the `state` field ignored (degraded mode changes nothing the widget shows); re-check on `open()` when older than 5 minutes or not ok; disconnect aborts and cleans up.
- States §7 with `askfolio:statechange`; `waiting` labels (`status.reading` with path for `read_file`, `status.searching`, `status.writing`, `status.waking` after 1 s without response on the health request or the first request), `streaming` with transient status line, `verifying`, `limited` (back to `idle` after `Retry-After`), `budget-exhausted`, `error` with Retry (puts the last message back), `409 conversation_limit` notice with New conversation.
- API §3: `open({ scope?, draft?, view? })` (scope change starts a new conversation with the `conversation.scopeChanged` divider; draft truncated to the message limit, caret at end, never sent automatically), `close()`, read-only `state`. The `view: "job-offer"` option opens a placeholder until task 19.
- Events §4 with exact `detail` shapes; no message text ever in a payload.
- Turnstile §6: script `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit` loaded on first open only; light-DOM `<div slot="turnstile">` projected through a `<slot>`; `turnstile.render(container, { sitekey, action: "askfolio_session", theme: "auto", callback, "error-callback" })`; `turnstile.remove()` once the session exists; `session.pending`, `session.failed` with retry.
- Session: token in a private field only (never storage, cookies or DOM); `401` → new session and one resend without `conversationId` (`conversation.expired`); `404 not_found` → one resend without `conversationId`.
- SSE client: `fetch` + `ReadableStream` reader + `SseParser` from `@askfolio/shared`; 45 s without bytes = dropped; no automatic retry; `message.interrupted` on a dropped stream; `message.text` replaces rendered text.
- Rendering §9: markdown parser with HTML disabled and a strict sanitiser allowlist (tags and `href` only; `h1`/`h2` demoted to `h3`; images as alt text; links only `http:`/`https:` with `target="_blank"` and `rel="noopener noreferrer nofollow"`); re-parse at most once per animation frame; insertion via sanitiser DOM output or `textContent`; Copy button on code blocks only when `validation` is `not_required`.
- Sources list under each answer: collapsed, first five then `sources.more`, path text with project label, never links.
- Copy table §8: every key in `en` and `fr` (including job-offer and report keys, used in 19); permanent `panel.disclosure`; `privacy.notice` with `privacy.link`.
- Theming §13: the 16 custom properties with defaults and `prefers-color-scheme`; launcher and panel `position: fixed`; panel DOM created on first open.
- Size budget: build step fails when gzipped `dist/askfolio-chat.js` exceeds 40 KB.
### Out (explicitly deferred to which task)
- Job-offer form, upload, report rendering; focus trap, focus return, `aria-live` announcements and other §11 details; demo page: 19.
## Deliverables
- `packages/widget/src/{element,attributes,state,events,lifecycle,health,turnstile,session,stream,chat-view,markdown,sources,i18n,styles,index}.ts`
- `packages/widget/scripts/check-size.mjs` (wired into `build`)
- `packages/widget/test/*.test.ts` (Vitest with a DOM environment, mocked `fetch` and a fake `turnstile` global)
## Acceptance criteria
1. Replaying each transcript of `docs/03` §8.4 through the mocked `fetch` produces the expected final DOM text, `askfolio:message` events with `validation`, and state sequence (`waiting` → `streaming` → `idle` for streamed; `waiting` → `verifying` → `idle` for buffered).
2. A stream cut before `done` ends in state `error` with `message.interrupted` and makes no second request.
3. Health failure, `snapshot: null`, and `budget: "exhausted"` yield `unavailable`, `unavailable`, `budget-exhausted`; `state: "degraded"` with a loaded snapshot and `budget: "ok"` yields `idle`; with `hide-when-unavailable` nothing is rendered.
4. `open({ draft })` fills the input and sends nothing (no `fetch` call to `/v1/chat`) until Send or Enter.
5. Sanitiser: raw `<script>`, `<img onerror>`, `javascript:` links, `![x](http://a/b.png)` and `style` attributes never produce elements or attributes in the shadow root; `h1` becomes `h3`.
6. No event `detail` contains the message or answer text (asserted for every dispatched event in the transcript tests).
7. The token never appears in `localStorage`, `sessionStorage`, `document.cookie` or any attribute.
8. Every copy key of `docs/08` §8 exists in both languages (test parses the table from the document).
9. `pnpm --filter @askfolio/widget build` passes the 40 KB gzip budget and fails when the limit is lowered artificially in a test.
10. The widget imports nothing from `@askfolio/service` or `@askfolio/cli` (dependency check passes).
## Verification
```bash
pnpm --filter @askfolio/widget test
pnpm --filter @askfolio/widget build
gzip -c packages/widget/dist/askfolio-chat.js | wc -c      # ≤ 40960
node scripts/check-deps.mjs
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```
## Notes for the implementer
- S09 defaults: Vite library mode (single ESM file, minified), Vitest with `happy-dom`, `marked` with HTML tokens escaped plus `dompurify` (suggested in `docs/08` §9, not binding).
- S21: `docs/06` §10 gives a longer disclosure text than `panel.disclosure` in `docs/08` §8. Default: use the `docs/08` copy table (the widget document owns UI strings) unless S21 is answered otherwise.
- S42 defaults: clicking a suggestion fills the input like a draft (never sends); a widget hidden at load by `hide-when-unavailable` stays hidden until reload; before a session exists, client-side limits use the defaults from `@askfolio/shared`, then the `limits` of the session response.
- Import only the root entry of `@askfolio/shared` (never `/node`).
- If the session runs out, split rendering (markdown, sources) into `18a`.
## Execution notes
