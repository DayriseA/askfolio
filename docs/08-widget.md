# 08 — Widget

The widget is the `<askfolio-chat>` custom element (`packages/widget`). It is the only part of Askfolio a visitor sees. It talks only to the service, over the contract in `docs/03-api-contract.md`, and holds no API key. Names and principles come from `docs/02-architecture.md`. An integrator who builds their own chat interface uses the headless client instead, a second build output of the same package (D13); its guide is `14-headless-client.md`. This document specifies the element only.

## 1. Loading

- One ES module file, `askfolio-chat.js`, built by `pnpm build` at `packages/widget/dist/askfolio-chat.js`. The integrator serves a pinned copy of it from their own static site (`02-architecture.md` section 3.1); `13-integration-guide.md` gives the whole path. From `v0.2.0` on, the GitHub release of each version carries the built file, with the headless client's files (D14); a commit without a release is built. There is no npm package. The service never serves the widget, so the widget can render its unavailable state when the service is down.
- Loaded with `<script type="module" async>`: it never blocks rendering, and if it fails to load the page is unaffected.
- No framework. Plain custom element with an open Shadow DOM, so host CSS does not leak in and widget CSS does not leak out.
- Importing the module defines `askfolio-chat` once (`customElements.get` guard), so loading it twice is harmless.
- Cloudflare's Turnstile script is loaded lazily, on first open, never at page load.

```html
<script type="module" async src="/assets/askfolio-chat.js"></script>
<askfolio-chat service-url="https://askfolio-jane.fly.dev" scope="all" lang="fr"
  contact-url="mailto:jane@example.com" privacy-url="/privacy"></askfolio-chat>
```

Content Security Policy the integrator must allow: `script-src 'self'` (the site serves the widget itself) and `https://challenges.cloudflare.com`; `frame-src https://challenges.cloudflare.com`; `connect-src` the service URL. `13-integration-guide.md` section 4.1 says how to merge them, and what a policy that restricts `style-src` means for the widget's `<style>`.

## 2. Attributes

| Attribute | Type | Default | Meaning |
|---|---|---|---|
| `service-url` | URL | required | Service origin, no trailing slash. Without it the element renders nothing and logs one console error. |
| `scope` | scope string | `all` | Default scope when `open()` gives none. Invalid values fall back to `all` with a console warning. |
| `lang` | `fr` \| `en` | see note | UI chrome language only. Never sent to the service. |
| `contact-url` | URL (`http(s):` or `mailto:`) | none | Shown when limits are reached, the budget is exhausted, or the service is unavailable. |
| `hide-when-unavailable` | boolean | absent | When present, the element renders nothing (no launcher) while the state is `unavailable` or `budget-exhausted` at load time. |
| `no-launcher` | boolean | absent | When present, no floating launcher button is rendered; the panel opens only through `open()`. |
| `privacy-url` | URL | none | Link shown in the privacy notice of the panel. |

The default `scope` is `all`. When `lang` is absent, the widget uses `fr` if `document.documentElement.lang` starts with `fr`, otherwise `en`. Attribute changes after connection are observed: `lang` re-renders the copy, `scope` changes the default for the next `open()`, `service-url` changes reset the element (new health check, session discarded).

The attribute list is the one fixed in `02-architecture.md` section 3.1. `no-launcher` serves a portfolio that drives the widget only from its own buttons, and `privacy-url` supports the notice the owner must give visitors.

## 3. JavaScript API

```ts
type AskfolioState =
  | "unavailable" | "idle" | "waiting" | "streaming" | "verifying"
  | "limited" | "budget-exhausted" | "error";

interface AskfolioChatElement extends HTMLElement {
  open(options?: { scope?: string; draft?: string; view?: "chat" | "job-offer" }): void;
  close(): void;
  readonly state: AskfolioState;
}
```

- `open()` shows the panel and moves focus into it. `scope` overrides the default; if it differs from the scope of the current conversation, a new conversation starts and the panel shows a divider. `draft` is placed in the input (truncated to the message limit) with the caret at the end; it is **never sent** until the visitor presses Send or Enter. Calling `open()` on an open panel applies the new options. In states `unavailable` and `budget-exhausted`, the panel opens on the corresponding notice.
- `view: "job-offer"` opens the job-offer form instead of the chat, so that a portfolio button such as "Check my fit with your offer" can open the form directly (`02-architecture.md` section 3.1).
- `close()` hides the panel. It does not abort an in-flight turn; the answer keeps arriving and is visible on reopen.
- `state` is read-only; assigning to it has no effect.

## 4. DOM events

All events are `CustomEvent`s dispatched on the element with `bubbles: true` and `composed: true`. They carry no message text, only its length and the metadata below, so a host script such as analytics that listens to them receives no conversation (the panel's shadow root is open, so the events are not what keeps the page's scripts from the text).

| Event | When | `detail` |
|---|---|---|
| `askfolio:open` | Panel becomes visible | `{ scope: string; view: "chat" \| "job-offer"; hasDraft: boolean }` |
| `askfolio:close` | Panel becomes hidden | `{}` |
| `askfolio:message` | A visitor message is sent, or an assistant message or report is complete | `{ role: "visitor" \| "assistant"; kind: "chat" \| "job-offer"; scope: string; length: number; conversationId?: string; turnId?: string; validation?: "not_required" \| "passed" \| "rewritten" \| "refused" }` |
| `askfolio:error` | Any error shown to the visitor | `{ code: string; httpStatus?: number }` (`code` is an API error code, or `network_error`, or `stream_dropped`) |
| `askfolio:statechange` | `state` changes | `{ state: AskfolioState; previous: AskfolioState }` |

The event list is the one fixed in `02-architecture.md` section 3.1. `askfolio:statechange` lets the host page hide its own "Ask about this project" buttons when the service is unavailable.

## 5. Lifecycle

1. **Connect.** Read attributes, attach the shadow root, call `GET /v1/health` with a 5 s timeout. Nothing is visible until it resolves, to avoid flicker. Result mapping (response shape in `03-api-contract.md` section 9): network failure, timeout, non-200 or `snapshot: null` → `unavailable`; `budget: "exhausted"` → `budget-exhausted`; otherwise `idle` (`ok`, `near_limit`, or a value the widget does not know, read as `ok`). The `state` field (state store degraded or not) is ignored: degraded mode changes nothing the widget shows. The health result (including `turnstileSiteKey`) is kept in memory.
2. **First open.** Load the Turnstile script, render the challenge (section 6), send the token to `POST /v1/sessions`. While this runs the input is usable but Send is disabled and shows `session.pending`. On `turnstile_failed`, show `session.failed` with a retry button that resets the challenge.
3. **Session token.** Kept in a private field only. Never written to storage, cookies or the DOM. A page reload starts over.
4. **Turns.** Each send is one `POST /v1/chat` (or `/v1/job-offer`) read as a stream. One turn at a time: Send is disabled while a turn is in flight.
5. **401.** Discard the token, create a new session (Turnstile again; usually invisible), then resend the same request once. If the request carried a `conversationId`, it is dropped (conversations belong to the old session), and the panel shows `conversation.expired`.
6. **404 `not_found` on a conversation.** Same as above without a new session: resend once without `conversationId`, show `conversation.expired`.
7. **Re-check.** On `open()`, if the last health result is older than 5 minutes or was not `ok`, health is called again before showing the panel.
8. **Disconnect.** Abort any in-flight request, remove the Turnstile widget, drop the token.

The widget never retries a turn after a dropped stream; it shows `message.interrupted` and lets the visitor resend.

## 6. Turnstile inside Shadow DOM

The Turnstile container is a light-DOM child the component creates (`<div slot="turnstile">`) and projects into the panel through a `<slot>`. Third-party iframes then behave as in a normal page. The challenge is rendered with `turnstile.render(container, { sitekey, action: "askfolio_session", theme: "auto", callback, "error-callback" })`, and removed with `turnstile.remove(widgetId)` once the session exists. If the owner configured an invisible widget in the Cloudflare dashboard, nothing is visible.

## 7. States

| State | Entered when | UI |
|---|---|---|
| `unavailable` | Health unreachable or `snapshot: null`; `503 service_unavailable` answering a request, before any stream opened | Launcher shows a muted style; panel shows `unavailable.text` and the contact link. Hidden entirely at load time if `hide-when-unavailable`. |
| `idle` | Ready for input | Input and Send enabled. Empty conversation shows the welcome text and nothing else: prewritten questions belong to the site, through `open({ draft })` (section 14). |
| `waiting` | Request sent, no `delta` yet and not verifying | Typing indicator with the localised progress label: `status.uploading` while a PDF is being sent; `status.readingOffer` for a job offer until the first `exploring` event with a tool; for `progress` stage `exploring`, `status.reading` (with `path`) when `tool` is `read_file`, otherwise `status.searching`; for stage `writing`, `status.writing`. Payload in `03-api-contract.md` section 8.2. Waking variant: when the first session creation or the first turn of the page has had no response after 1 second, typically while the Fly machine resumes from suspend, the label is `status.waking` until a response or a `progress` event arrives. There is no separate waking state. |
| `streaming` | First `delta` received | Text grows in place; Send disabled. A `progress` event received while streaming (the model called a tool between text chunks, or the turn switched to buffered mode after a private file was read) updates a transient status line under the text with the labels of `waiting` and `verifying`, without clearing the text; the next `delta` hides the status line. On `message`, the rendered text is replaced by `message.text`. |
| `verifying` | `progress` with stage `verifying` | Indicator with `status.checking`. |
| `limited` | `429 rate_limited`; or a `done` whose `visitorShare` is 100 (never one read after the 00:00 UTC that followed its request, below) | Input disabled, `limited.text` and contact link. Returns to `idle` after `Retry-After` seconds if the panel is still mounted. A quota, the concurrency caps, or other turns in flight holding what remains of the day's budget (`Retry-After: 5`, `05-agent-runtime.md` section 9.2): never the day's end. At the visitor's spend ceiling (the refusal names `limit: "visitor_daily_budget"`, or a turn ended at a share of 100, D9), `usage.reached` instead, with the hour the count starts again (00:00 UTC) in the visitor's local time, and the contact link; it lasts until then (after a refusal, for its `Retry-After`, as above). When the turn that reached 100 delivered an answer or a report, it stays shown and is announced first, then the notice; when that turn failed, the notice shows the failure's line (`error.generic` or `error.network`) above `usage.reached`, without Retry. |
| `budget-exhausted` | Health says exhausted, or `503 budget_exhausted`; never a `done` alone (its `budget` `exhausted` is a line in `idle`, below) | Input disabled, `budget.text` with the hour the day's budget resets (the 00:00 UTC that follows the request, or the end of the refusal's `Retry-After`) in the visitor's local time, and the contact link. Re-checked on the next `open()` after that hour: for a health answer read after the 00:00 UTC that followed its request, that hour is already past, and the next `open()` checks again. |
| `error` | Network failure, dropped stream, `error` event, `internal_error`, unexpected status | `error.generic` or `error.network` with a Retry button. In chat, Retry puts the last visitor message back in the input. In the job-offer view, the widget brings the error and Retry button into view without moving focus, including when the visitor returns to the form after an analysis failed in the background. Retry returns focus to the form with the offer still in place. In both views the visitor submits again. An `error` event is a turn that failed after its stream opened, whatever its code: `service_unavailable` there (the model provider failed, the turn's deadline passed, or the judge could not check an answer about a private project, D8) gives this state, with `error.generic` and Retry, never `unavailable`. When the turn's `done` reports the visitor's share at 100, the state is `limited` instead, with this line above its notice and no Retry, since sending is closed until 00:00 UTC. |

`409 conversation_limit` keeps the state `idle` and shows `limited.conversation` with a New conversation button. Client-side checks (message length, PDF size and type, page limit unknown until upload) show inline errors without leaving `idle`. A chosen PDF replaces the previous one at once, before its check ends, and is dropped if the check refuses it. The job-offer form stays editable while an analysis runs; when the report or the refusal arrives, the widget clears only the text and the file it sent, so an offer typed or a file chosen meanwhile stays.

**The visitor's share and the service's budget** (D9; `03-api-contract.md` section 2.2). The widget keeps the last `visitorShare` and `budget` it received, from health (`budget` only), the session response, a `done` event or a refusal, for the UTC day of the request that carried them: the moment the widget sent the health request, the `POST /v1/sessions`, or the `POST` that a refusal answers or that opened the stream a `done` ends, by the visitor's clock. At 00:00 UTC both are forgotten, as the service's counts start again. A response whose request was sent before a 00:00 UTC and that is read at or after it is read as a response without them: nothing tells which day the service counted, so the widget keeps neither field and keeps what it holds (a value of the new day, received meanwhile from another response, stays). Everything else of that response is used as usual: a refusal gives `limited` for its `Retry-After`, an answer is shown, health gives its state. Such a response brings no gauge and no line of its own, and its `done` never gives `limited`. They are not persisted with the session.

- **The gauge.** Nothing below `VISITOR_SHARE_SHOWN_FROM_PERCENT` (50). From 50 to 100, under the status line: the sentence `usage.share` with the share, and beside it a thin bar filled to the share in the muted colour on the border colour. The bar is decoration (`aria-hidden`), never colour alone: the sentence carries the information, as text a screen reader reads in place. It is not a live region: a turn that moves the share is not announced, so a visitor using a screen reader is not interrupted at every answer. The share is the visitor's own, never the service's budget, and never an amount.
- **At 100.** The state `limited` with `usage.reached`, the hour in the visitor's local time, and the contact link, as for the other limits. `limited` hides nothing: the launcher, the panel and the conversation stay as they are.
- **A day closed by a turn.** A `done` whose `budget` is `exhausted` leaves the state as it would have been (the answer shown, `idle`): the notice shows `budget.text` with the hour and the contact link, as a line, announced after the answer. Only a `503 budget_exhausted` or health moves to `budget-exhausted`: a site may hide its openers in that state (`13-integration-guide.md` section 3.4), which would leave the answer unreachable.
- **Close to the service's limit.** In `idle`, when `budget` is `near_limit` (from 75 % of the daily budget), the notice shows one discreet line, `budget.near`, with the hour the budget resets in the visitor's local time; no gauge, no percentage, nothing that needs a pointer. `409 conversation_limit` takes the notice first.
- **The hour.** The next 00:00 UTC (for `budget-exhausted`, the one that follows the request; after a refusal, the end of its `Retry-After`) formatted with `toLocaleTimeString` in the widget's language, hours and minutes, in the time zone of the visitor's browser.
- A response without `visitorShare` shows no gauge. A field the widget does not know is ignored, and a `budget` value it does not know is read as `ok` (`03-api-contract.md` section 1).

## 8. UI copy

Every visible string. `{x}` are placeholders. The welcome keys exist per scope kind.

| Key | en | fr |
|---|---|---|
| `launcher.label` | Ask the AI assistant | Demander à l'assistant IA |
| `panel.title` | Portfolio assistant | Assistant du portfolio |
| `panel.disclosure` | AI assistant. Answers may contain mistakes. | Assistant IA. Les réponses peuvent contenir des erreurs. |
| `panel.close` | Close | Fermer |
| `panel.newConversation` | New conversation | Nouvelle conversation |
| `panel.jobOffer` | Analyse a job offer | Analyser une offre d'emploi |
| `scope.label` | Topic: {scope} | Sujet : {scope} |
| `scope.profile` | profile | profil |
| `scope.all` | all projects | tous les projets |
| `scope.project` | project {id} | projet {id} |
| `welcome.profile` | Hi! Ask me about the background, skills and experience of the author of this portfolio. | Bonjour ! Posez-moi vos questions sur le parcours, les compétences et l'expérience de l'auteur de ce portfolio. |
| `welcome.project` | Hi! Ask me anything about the project {id}: goals, architecture, choices. | Bonjour ! Posez-moi vos questions sur le projet {id} : objectifs, architecture, choix techniques. |
| `welcome.all` | Hi! Ask me about the author of this portfolio and any of their projects. | Bonjour ! Posez-moi vos questions sur l'auteur de ce portfolio et ses projets. |
| `privacy.notice` | Questions are logged anonymously to improve this assistant. Do not share sensitive information. | Les questions sont journalisées anonymement pour améliorer l'assistant. Ne partagez pas d'informations sensibles. |
| `privacy.link` | Privacy | Confidentialité |
| `input.label` | Your question | Votre question |
| `input.placeholder` | Ask a question… | Posez votre question… |
| `input.send` | Send | Envoyer |
| `input.counter` | {n}/{max} | {n}/{max} |
| `input.tooLong` | Your message is too long ({max} characters max). | Votre message est trop long ({max} caractères maximum). |
| `session.pending` | Checking that you are human… | Vérification anti-robot… |
| `session.failed` | The human check failed. Please try again. | La vérification anti-robot a échoué. Veuillez réessayer. |
| `status.waking` | Waking up the assistant… | Réveil de l'assistant… |
| `status.searching` | Looking through the files… | Recherche dans les fichiers… |
| `status.reading` | Reading {path} | Lecture de {path} |
| `status.writing` | Writing the answer… | Rédaction de la réponse… |
| `status.checking` | Checking the answer before showing it… | Vérification de la réponse avant affichage… |
| `status.readingOffer` | Reading the job offer… | Lecture de l'offre… |
| `status.uploading` | Sending the document… | Envoi du document… |
| `sources.title` | Sources | Sources |
| `sources.more` | +{n} more | +{n} autres |
| `code.copy` | Copy | Copier |
| `message.interrupted` | The answer was interrupted. | La réponse a été interrompue. |
| `conversation.expired` | Your previous conversation expired. A new one has started. | Votre conversation précédente a expiré. Une nouvelle a commencé. |
| `conversation.scopeChanged` | New conversation. Topic: {scope} | Nouvelle conversation. Sujet : {scope} |
| `error.generic` | Something went wrong. Please try again. | Une erreur est survenue. Veuillez réessayer. |
| `error.network` | The assistant cannot be reached. Check your connection and try again. | L'assistant est injoignable. Vérifiez votre connexion et réessayez. |
| `error.retry` | Try again | Réessayer |
| `limited.text` | You have reached the message limit for now. Please come back later or get in touch directly. | Vous avez atteint la limite de messages pour le moment. Revenez plus tard ou prenez contact directement. |
| `limited.conversation` | This conversation has reached its maximum length. Start a new one to continue. | Cette conversation a atteint sa longueur maximale. Démarrez-en une nouvelle pour continuer. |
| `budget.text` | The assistant has reached its daily limit and will be back at {time}. | L'assistant a atteint sa limite quotidienne et sera de retour à {time}. |
| `budget.near` | The assistant is close to its daily limit and may pause until {time}. | L'assistant approche de sa limite quotidienne et pourrait s'interrompre jusqu'à {time}. |
| `usage.share` | You have used {n}% of your daily limit. | Vous avez utilisé {n} % de votre limite quotidienne. |
| `usage.reached` | You have reached your limit for today. You can ask again from {time}. | Vous avez atteint votre limite pour aujourd'hui. Vous pourrez à nouveau poser des questions à partir de {time}. |
| `unavailable.text` | The assistant is currently unavailable. | L'assistant est actuellement indisponible. |
| `contact.link` | Get in touch | Prendre contact |
| `jobOffer.title` | Job offer analysis | Analyse d'offre d'emploi |
| `jobOffer.intro` | Paste the job offer or upload it as a PDF. The file and the text are not stored and not logged. | Collez l'offre ou déposez-la en PDF. Le fichier et le texte ne sont ni conservés ni journalisés. |
| `jobOffer.textLabel` | Job offer text | Texte de l'offre |
| `jobOffer.textPlaceholder` | Paste the full text of the offer here… | Collez ici le texte complet de l'offre… |
| `jobOffer.fileLabel` | Or upload a PDF ({size} MB and {pages} pages max) | Ou déposez un PDF ({size} Mo et {pages} pages maximum) |
| `jobOffer.fileRemove` | Remove the file | Retirer le fichier |
| `jobOffer.submit` | Analyse | Analyser |
| `jobOffer.back` | Back to the chat | Retour au chat |
| `jobOffer.errorType` | Only PDF files are accepted. | Seuls les fichiers PDF sont acceptés. |
| `jobOffer.errorSize` | The file is too large ({size} MB max). | Le fichier est trop volumineux ({size} Mo maximum). |
| `jobOffer.errorUnreadable` | The text of this PDF could not be read. Please paste the offer instead. | Le texte de ce PDF n'a pas pu être lu. Veuillez coller l'offre à la place. |
| `jobOffer.errorTooShort` | This text is too short to be a job offer. | Ce texte est trop court pour être une offre d'emploi. |
| `jobOffer.errorTooLong` | This text is too long ({max} characters max). | Ce texte est trop long ({max} caractères maximum). |
| `jobOffer.notice` | The analysis will be generated by an AI assistant from the content of this portfolio. It may be incomplete or wrong and must be reviewed by a human. It is not an assessment of the candidate and does not replace an interview. | L'analyse sera générée par un assistant IA à partir du contenu de ce portfolio. Elle peut être incomplète ou erronée et doit être relue par un humain. Elle ne constitue pas une évaluation du candidat et ne remplace pas un entretien. |
| `report.summary` | Summary | Synthèse |
| `report.requirements` | Requirements | Exigences |
| `report.importance.must` | Required | Requis |
| `report.importance.nice` | Nice to have | Souhaité |
| `report.match.strong` | Strong match | Correspondance forte |
| `report.match.partial` | Partial match | Correspondance partielle |
| `report.match.none` | No evidence found | Aucun élément trouvé |
| `report.match.unknown` | Cannot be assessed | Non évaluable |
| `report.evidence` | Evidence | Éléments |
| `report.evidence.profile` | Profile | Profil |
| `report.gaps` | Gaps | Écarts |
| `report.questions` | Questions to ask the candidate | Questions à poser au candidat |
| `report.truncated` | The offer was long; only its first part was analysed. | L'offre était longue ; seule sa première partie a été analysée. |

The report body (summary, requirements, evidence, gaps, questions) is written by the service in the language of the offer, and its disclaimer is the fixed text of `09-job-offer-analysis.md` section 6, in French for an offer in French and in English otherwise; only the headings above follow `lang`. `jobOffer.notice` is the notice before an analysis of `09-job-offer-analysis.md` section 6, the report disclaimer's ideas in the future tense, shown above the job-offer form in the widget's language, so that the notice sits next to the upload control before any report exists (`06-security-and-abuse.md` section 10); a report shows its own disclaimer. `jobOffer.intro` is followed by `privacy.link` when `privacy-url` is set. The refusal text of a refused turn comes from the service.

## 9. Markdown rendering and sanitisation

The agent's answers are markdown. The widget is not a security boundary for private code (the validation layer is), but it is the boundary for script injection into the host page.

- Parse with HTML disabled: raw HTML in the markdown is rendered as escaped text, never as elements.
- Sanitise the parser output with a strict allowlist: `p`, `br`, `strong`, `em`, `del`, `code`, `pre`, `blockquote`, `ul`, `ol`, `li`, `a`, `h3`–`h6` (`h1`/`h2` are demoted to `h3`), `table`, `thead`, `tbody`, `tr`, `th`, `td`, `hr`. Allowed attributes: `href` on `a`, and the numeric `start` of an `ol`. No `style`, no `class` from content, no event handlers, no `id`.
- No images: `![alt](url)` renders as the alt text. No iframes, forms or media.
- Links: kept only if `new URL(href)` succeeds with protocol `http:` or `https:`, without credentials (`user@host`) and without a backslash in `href`; otherwise the link text is rendered as plain text. Kept links get `target="_blank"` and `rel="noopener noreferrer nofollow"`.
- Code blocks: rendered as `<pre><code>` without syntax highlighting. When `message.validation` is `not_required` (public content) a Copy button is shown. For judged answers code blocks are not expected; if one appears, it is rendered as plain preformatted text without a Copy button.
- Streaming: the accumulated text is re-parsed and re-sanitised at most once per animation frame and once per 100 ms. On `message`, the rendered text is replaced by `message.text`.
- Bounds: an answer longer than 50 000 characters, with a run of more than 32 identical marker characters, more than 1 000 inline delimiters outside fenced code, or more than 16 nesting markers at the start of a line, and any answer the parser fails on, is rendered as plain text (paragraph and line breaks only).
- Insertion into the shadow root uses the sanitiser's DOM output or `textContent`, never string concatenation into `innerHTML`.

The parser is `marked`, used for its tokens only. The sanitiser is the widget's own token renderer: it builds the DOM with `createElement` and text nodes from the tokens, creating only the elements and attributes allowed above, so the allowlist holds by construction and no HTML string is ever parsed. No HTML sanitising library such as DOMPurify is used; with one, the parser and sanitiser alone would weigh about 27 KB gzipped (section 12), for a guarantee the token renderer already gives.

## 10. Disclosure, sources and the job-offer report

- **AI disclosure.** `panel.disclosure` sits permanently under the panel title, visible in every state and view, including the job-offer report. `privacy.notice` (with `privacy.link` when `privacy-url` is set) is shown above the input in an empty conversation. Above the job-offer form, `jobOffer.intro` says that the offer is neither stored nor logged and is followed by the same link, then comes `jobOffer.notice` (section 8).
- **Sources.** Under each assistant message, a collapsed `sources.title` list shows the file names from the `sources` event: the path, with the project id as a label. The first five are visible, then `sources.more`. Paths are text, not links, and no file content is ever shown, for any tier.
- **Report.** Rendered from the `result` event as structured HTML, not markdown: the disclaimer box first, then summary, then one row per requirement (requirement text, importance tag, match badge, evidence list with project label, description and, for public projects, file paths), then gaps and questions. All strings go through `textContent`. Rendering rules are completed in `docs/09-job-offer-analysis.md`.

## 11. Accessibility

- The launcher is a `<button>` with `aria-haspopup="dialog"` and `aria-expanded`.
- The panel is `role="dialog"`, `aria-modal="true"`, `aria-labelledby` the title. When open, focus moves to the input (or the first form field in the job-offer view) and Tab is trapped inside the panel. Escape closes it. On close, focus returns to the element that had focus when `open()` was called.
- The message list is `role="log"`. While an answer streams, its container has `aria-busy="true"`; when `message` arrives, the final text is announced once through a visually hidden `aria-live="polite"` region. Progress labels are announced through the same region, at most once per stage.
- The share gauge (section 7) is a sentence read in place, never announced; its bar is `aria-hidden`. A notice (`usage.reached`, `budget.near`, `budget.text`) is announced once through the polite region when it appears.
- Enter sends, Shift+Enter inserts a newline. Every control has a visible label or `aria-label` from the copy table. Touch targets are at least 44×44 px. Default colours meet WCAG AA contrast. Animations are disabled under `prefers-reduced-motion`.

## 12. Size and performance budget

- Size: every build prints the gzipped size of `dist/askfolio-chat.js` (zlib level 6, markdown parser and sanitiser included) and fails when it exceeds the last validated threshold by more than 2 KB (2048 bytes). The validated thresholds and their justifications live in `packages/widget/size-budget.json`, checked by `packages/widget/scripts/check-size.mjs` in the widget's `build` script.
- Raising the threshold: an increase past it is taken in the same commit as a new entry of `size-budget.json` (the new threshold in bytes, which is the new size or a figure rounded above it, the date, and one justification line: what is added, how many KB, and the alternatives considered). Raising it is a normal, documented decision, not an exception. A size far under the threshold is lowered the same way, so that the next increase is noticed.
- The same `build` writes the headless client's files, `dist/askfolio-client.js` and `dist/askfolio-markdown.js` (`14-headless-client.md` section 2), and prints their gzipped sizes too, checked against no threshold; the threshold above applies to `askfolio-chat.js` only, which stays one file.
- Runtime dependencies: a markdown parser and a sanitiser, nothing else. Turnstile is loaded from Cloudflare at first open and does not count.
- The size is a trigger threshold, not a fixed cap. No arbitrary cap applies: every weight increase is weighed (pros, cons, cheaper alternatives) and owned through its justification line. The automatic measurement exists because increases usually arrive as side effects nobody sees: importing `SseParser` from a module of `@askfolio/shared` that uses zod would pull in all of zod, about 35 KB gzipped.
- The widget uses no zod at runtime. It takes the shared contracts of `@askfolio/shared` as types, and its shared values (`SseParser`, the event payload enumerations, the error codes, the scope grammar, text normalisation and limits) from zod-free modules of that package; it checks responses and events with type guards over those types. The shared Zod schemas would bring zod into the bundle, about 35 KB gzipped on its own, as much as the whole widget, to repeat a validation the service already does.
- At page load the widget performs one request (`GET /v1/health`) and renders only the launcher. Panel DOM is created on first open.
- Panel opening must not cause layout shift of the host page: the panel and launcher are `position: fixed`.

## 13. Theming

CSS custom properties, set on the element or any ancestor, inherited through the shadow boundary. Defaults follow `prefers-color-scheme`. The AI disclosure is drawn like the assistant bubbles (main text on the surface colour, at least 12 px), so no theme hides it without hiding the answers too (rule 13).

| Property | Default (light) | Purpose |
|---|---|---|
| `--askfolio-font-family` | `system-ui, sans-serif` | All text |
| `--askfolio-font-size` | `15px` | Base size |
| `--askfolio-color-bg` | `#ffffff` | Panel background |
| `--askfolio-color-surface` | `#f4f4f5` | Assistant bubbles, AI disclosure, report rows |
| `--askfolio-color-text` | `#18181b` | Main text, AI disclosure |
| `--askfolio-color-muted` | `#52525b` | Progress, sources |
| `--askfolio-color-border` | `#e4e4e7` | Borders, dividers |
| `--askfolio-color-accent` | `#2563eb` | Launcher, Send, links, visitor bubbles |
| `--askfolio-color-accent-contrast` | `#ffffff` | Text on accent |
| `--askfolio-color-error` | `#b91c1c` | Errors |
| `--askfolio-radius` | `12px` | Panel and bubble radius |
| `--askfolio-shadow` | `0 8px 32px rgb(0 0 0 / 0.18)` | Panel shadow |
| `--askfolio-panel-width` | `400px` | Panel width (full width below 480 px viewport) |
| `--askfolio-panel-height` | `min(640px, 85vh)` | Panel height (full height below 480 px viewport) |
| `--askfolio-offset` | `20px` | Distance of launcher and panel from the bottom-right corner |
| `--askfolio-z-index` | `2147483000` | Stacking |

## 14. Integration recipe (static site)

```html
<askfolio-chat service-url="https://askfolio-jane.fly.dev" scope="all" lang="en"
  contact-url="mailto:jane@example.com" privacy-url="/privacy" hide-when-unavailable></askfolio-chat>

<!-- On a project page -->
<button class="ask" data-scope="project:billing-engine"
  data-draft="What was the hardest technical problem in this project?" hidden>Ask about this project</button>
<button class="ask" data-view="job-offer" hidden>Check my fit with your job offer</button>

<script type="module" async src="/assets/askfolio-chat.js"></script>
<script type="module">
  await customElements.whenDefined("askfolio-chat");
  const chat = document.querySelector("askfolio-chat");
  const buttons = document.querySelectorAll("button.ask");
  const sync = (state) => buttons.forEach((b) => (b.hidden = state === "unavailable" || state === "budget-exhausted"));
  chat.addEventListener("askfolio:statechange", (e) => sync(e.detail.state));
  sync(chat.state);
  buttons.forEach((b) => b.addEventListener("click", () =>
    chat.open({ scope: b.dataset.scope, draft: b.dataset.draft, view: b.dataset.view })));
</script>
```

Buttons start `hidden` so a page without the service never shows them. `13-integration-guide.md` gives the ordered path around this recipe, with the script in a file, which a Content Security Policy needs no hash for. Language toggles on the portfolio set the `lang` attribute; the agent still answers in the language of the visitor's question.

## 15. Development recipe

1. From the owner workspace, push a snapshot with `askfolio push --target local:<askfolio checkout>/snapshot` (the directory that `deploy/docker-compose.yml` mounts read-only at `/snapshot`, `07-maintainer-cli.md` section 3.1). Use Turnstile test keys: `ASKFOLIO_TURNSTILE_SITE_KEY=1x00000000000000000000AA`, `ASKFOLIO_TURNSTILE_SECRET=1x0000000000000000000000000000000AA`, and set `ASKFOLIO_ALLOWED_ORIGINS=http://localhost:5173`, as `deploy/.env.example` does. Without `ASKFOLIO_STATE_URL`, the development service keeps its state in memory.
2. Build, copy the widget build into the demo page, and start the stack, from the checkout: `node scripts/container.mjs -c 'pnpm build && pnpm --filter ./examples/portfolio-demo prepare-assets'`, then `docker compose -f deploy/docker-compose.yml up -d --build`. The service listens on `http://localhost:8787` (`ASKFOLIO_PORT`); the compose `demo` service serves the demo page on `http://localhost:5173`, a static page that loads the local widget build, has buttons for each scope and a job-offer button, and logs every `askfolio:*` event to the console. After a new push, `docker compose -f deploy/docker-compose.yml restart askfolio`. After a change of the service's variables in `<checkout>/.env`, recreate the service with `docker compose -f deploy/docker-compose.yml up -d askfolio`: `restart` keeps the former environment, and reloading the page is not enough.
3. To rebuild the widget on change, run `node scripts/container.mjs pnpm --filter @askfolio/widget dev`, which publishes no port, so nothing collides with the stack. After a rebuild, run `node scripts/container.mjs pnpm --filter ./examples/portfolio-demo prepare-assets` again and reload the page.
4. To test degraded states, each variable changed in `<checkout>/.env` followed by `docker compose -f deploy/docker-compose.yml up -d askfolio` before the page is reloaded: stop the service (`unavailable`), set `ASKFOLIO_DAILY_BUDGET_USD` to `0`, the manual kill switch (`budget-exhausted`), lower `ASKFOLIO_SESSION_MAX_MESSAGES` (`limited`), set `ASKFOLIO_VISITOR_DAILY_BUDGET_USD` to `0.01` and ask until the notice appears (each answer adds its cost to the share: the gauge from 50, `limited` at the visitor's limit with the hour at 100; about 0.01 USD in all), or use the always-fail test keys `2x00000000000000000000AB` / `2x0000000000000000000000000000000AA` (`session.failed`).

Automated widget tests run against a mocked `fetch` that replays the SSE transcripts of `docs/03-api-contract.md` section 8.4, including a stream cut before `done`.
