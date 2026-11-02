# 22 — Widget core: element, session, chat stream
**Status:** done
**Depends on:** 20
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
- API §3: `open({ scope?, draft?, view? })` (scope change starts a new conversation with the `conversation.scopeChanged` divider; draft truncated to the message limit, caret at end, never sent automatically), `close()`, read-only `state`. The `view: "job-offer"` option opens a placeholder until task 23.
- Events §4 with exact `detail` shapes; no message text ever in a payload.
- Turnstile §6: script `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit` loaded on first open only; light-DOM `<div slot="turnstile">` projected through a `<slot>`; `turnstile.render(container, { sitekey, action: "askfolio_session", theme: "auto", callback, "error-callback" })`; `turnstile.remove()` once the session exists; `session.pending`, `session.failed` with retry.
- Session: token in a private field only (never storage, cookies or DOM); `401` → new session and one resend without `conversationId` (`conversation.expired`); `404 not_found` → one resend without `conversationId`.
- SSE client: `fetch` + `ReadableStream` reader + `SseParser` from `@askfolio/shared`; 45 s without bytes = dropped; no automatic retry; `message.interrupted` on a dropped stream; `message.text` replaces rendered text.
- Rendering §9: markdown parser with HTML disabled and a strict sanitiser allowlist (tags and `href` only; `h1`/`h2` demoted to `h3`; images as alt text; links only `http:`/`https:` with `target="_blank"` and `rel="noopener noreferrer nofollow"`); re-parse at most once per animation frame; insertion via sanitiser DOM output or `textContent`; Copy button on code blocks only when `validation` is `not_required`.
- Sources list under each answer: collapsed, first five then `sources.more`, path text with project label, never links.
- Copy table §8: every key in `en` and `fr` (including job-offer and report keys, used in 23); permanent `panel.disclosure`; `privacy.notice` with `privacy.link`.
- Theming §13: the 16 custom properties with defaults and `prefers-color-scheme`; launcher and panel `position: fixed`; panel DOM created on first open.
- Size budget: build step fails when gzipped `dist/askfolio-chat.js` exceeds 40 KB. (Superseded by task 27d: a trigger threshold, `docs/08` §12 and `packages/widget/size-budget.json`.)
### Out (explicitly deferred to which task)
- Job-offer form, upload, report rendering; focus trap, focus return, `aria-live` announcements and other §11 details; demo page: 23.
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
9. `pnpm --filter @askfolio/widget build` passes the 40 KB gzip budget and fails when the limit is lowered artificially in a test. (Superseded by task 27d: a trigger threshold, `docs/08` §12 and `packages/widget/size-budget.json`.)
10. The widget imports nothing from `@askfolio/service` or `@askfolio/cli` (dependency check passes).
## Verification
```bash
pnpm --filter @askfolio/widget test
pnpm --filter @askfolio/widget build
gzip -c packages/widget/dist/askfolio-chat.js | wc -c      # ≤ 40960 (until task 27d; now the threshold of size-budget.json, plus 2 KB)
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
- **Done.** `@askfolio/widget` builds `dist/askfolio-chat.js`, one minified ES module defining `<askfolio-chat>` (guarded by `customElements.get`) with an open shadow root: `src/{element,attributes,state,events,lifecycle,health,turnstile,session,stream,chat-view,markdown,sources,i18n,styles,index}.ts`, `scripts/check-size.mjs` run by `build` after `vite build`, tests under `test/` (Vitest, happy-dom, mocked `fetch`, fake `turnstile` global; `test/setup.ts` fails any test that reaches the real `fetch`).
- **Shared contracts, size budget (S84 (a)).** Any zod schema of `@askfolio/shared` brings zod into the bundle (35 KB gzipped alone), and `marked` with DOMPurify is 27.3 KB, against a 40 KB budget shared with task 23. The widget therefore imports shared types (`import type`) and only zod-free values: `SseParser`, `SSE_EVENT_NAMES`, `ERROR_CODES`, the scope grammar, `normaliseVisitorText`/`codePointLength` and the limits. In `@askfolio/shared`, `SseParser` and the framing constants moved to `sse-parser.ts`, `ERROR_CODES` to `error-codes.ts`, the scope grammar (plus a new `isScope` guard) to `scope-grammar.ts`; each is re-exported unchanged by its former module and the root entry, so no other package changed. The widget's Vite config treats the shared modules as side-effect free so the unused ones are dropped, and minifies the output (Vite does not minify whitespace in library ES mode). Payloads are checked with type guards over the shared types. `marked` (lexer only) parses; the sanitiser is the widget's token renderer, an allowlist by construction (DOMPurify dropped; S09 otherwise applied: Vite library mode, Vitest with happy-dom, `marked`).
- **New shared constants** (rule 11): `CLIENT_HEALTH_TIMEOUT_MS` (5 s), `WIDGET_HEALTH_MAX_AGE_MS` (5 min), `WIDGET_WAKING_DELAY_MS` (1 s), `WIDGET_SOURCES_VISIBLE` (5), `WIDGET_RETRY_AFTER_FALLBACK_SECONDS` (60, S84 (c)); `CLIENT_STREAM_STALL_MS` reused.
- **Docs.** `docs/08` §8 gains `code.copy` (S84 (b)); §13 draws the disclosure with the bubble colours (S84 (d), rule 13). S21 default applied (the `docs/08` disclosure text), S42 defaults applied (suggestion fills the input; hidden at load stays hidden; shared limits before the session), S84 (a) to (i) added with their defaults.
- **Rule 1.** Health is called once at connect (5 s timeout, body included) and again only from `open()`; every failure (network, timeout, non-200, non-JSON, wrong shape, empty site key, `snapshot: null`) yields `unavailable`, each test counting the requests and failing on any page error or unhandled rejection. Every element callback and public method is guarded. No automatic retry except the single resend of a `401` or `404 not_found`; `limited` returns to `idle` on a timer without any request.
- **Deviations.** DOMPurify not used (S84 (a)). The `job-offer` view is a placeholder (title and Back) until task 23. Escape, the focus trap and focus return, `aria-live` and `aria-busy` stay in task 23 (Enter to send and focus into the panel on `open()` are here).
- **Verification.** `pnpm --filter @askfolio/widget test`: 8 files, 126 tests passed (transcripts of `docs/03` §8.4 read from the document; sanitiser attack list; copy table and theming defaults parsed from `docs/08`; a Vite build into `os.tmpdir()` checked against the budget and against a lowered limit). `pnpm --filter @askfolio/widget build`: 30 694 bytes gzipped (zlib level 6), budget 40 960; `gzip -c … | wc -c`: 30 342. `node scripts/check-deps.mjs`: passed. Baseline `pnpm lint && pnpm typecheck && pnpm test && pnpm build`: passed (shared 276, state 273, widget 126, cli 495, service 719 tests).
- **Follow-ups (task 23).** About 10 KB of budget remain for the job-offer form and report, the §11 accessibility details and the demo page; the report renderer can reuse `Copy`, `renderSources` and `readStream` (`result` events are already decoded and ignored by the chat).
- **Review.** Verdict approve with fixes; every finding fixed. (1) `marked` overflowed its stack on 8 000 `>` and on 5 000 `*` around a letter, and took seconds on 10 000 `_a `: a linear pre-check (`lexable`, bounds `WIDGET_MARKDOWN_MAX_CHARS`, `_MAX_RUN`, `_MAX_DELIMITERS`, `_MAX_LINE_DEPTH` in `@askfolio/shared`) renders such answers as plain text, the lexer call and every render (message path and animation-frame callback) are guarded with a plain-text fallback, and streaming re-renders at most every `WIDGET_STREAM_RENDER_INTERVAL_MS`; tests cover the three inputs (parser never called, streamed answer ends `idle` without error) and a throwing parser (S84 (j)). (2) The payload enumerations (`PROGRESS_STAGES`, `MESSAGE_MODES`, `MESSAGE_VALIDATIONS`, `SOURCE_KINDS`, `DONE_STATUSES`) are exported from `sse-parser.ts`; the shared schemas use `z.enum` over them and the widget imports them. (3) `docs/08` §9 and §12 record the token-renderer sanitiser and the zod-free consumption as Decisions (DOMPurify suggestion removed); S09's answer notes the supersession. (4) `encodeSseEvent` and its JSDoc have their `\n` escapes back; the moved shared modules hold no control bytes. (5) Links with credentials or a backslash render as text. (6) Ordered lists keep `start` (§9 allowlist updated); numeric references decode as the HTML parser does (C1 remap, invalid code points to U+FFFD) plus a short list of named ones; an invalid scope warns once per value; `state` reports `unavailable` or `budget-exhausted` when hidden at load; the Turnstile script times out after `WIDGET_TURNSTILE_LOAD_TIMEOUT_MS` into `session.failed` (S84 (k)). Widget: 139 tests; bundle 31 552 bytes gzipped (about 9.4 KB left for task 23).
