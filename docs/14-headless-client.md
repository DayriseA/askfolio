# 14 — Headless client

This guide is for an agent, or a person, who builds a portfolio's own chat interface on the Askfolio headless client. The reader works in the portfolio's own repository, with a clone of the Askfolio repository next to it, typically after a request such as "build our own chat interface on Askfolio". It gives the whole path in order: a running service, the client files, the interface, what the site owns, the checks, and the points where you stop and ask the human. Everything the client does is in this guide; you do not need to read Askfolio's code. `askfolio guide headless` prints this file.

**Which option.** Askfolio offers two (D13). The widget, `<askfolio-chat>`, is a finished chat panel in a fixed corner that needs no code: if that is what the human wants, stop here and follow the integration guide, `docs/13-integration-guide.md` (`askfolio guide integration`). The headless client has no visuals: it talks to the service (health, Turnstile, sessions, the streamed answers, job offers) and the page draws everything. Choosing it makes the site responsible for what the widget did on screen: the AI disclosure, safe rendering of answers, the site working without the service, accessibility and the notices (section 4).

The integration guide stays the reference for what both options share: the running service (its section 1), the origins and Turnstile hostnames (sections 4.2 and 4.3), the privacy page (section 4.4) and production (section 7). This guide points there instead of copying, and says what differs. Getting the owner's content into a service is the job of the operator guide (`docs/12-operator-guide.md`, `askfolio guide`).

Placeholders:

- `<site>`: the portfolio's repository. `<checkout>`: the clone of the Askfolio repository. `<workspace>`: the owner workspace (`docs/12-operator-guide.md` section 2.1).
- `<origin>`: the site's local origin, `scheme://host:port`, exactly as the browser's address bar shows it, for example `http://localhost:4000`.
- `<service-url>`: the service's origin. Locally it is `http://localhost:8787`.
- `<id>`: a project id.
- `askfolio`: the CLI, `node <checkout>/packages/cli/dist/bin.js`, after a build of the checkout (section 2).
- Addresses under `example.com` and the project id `billing-engine` are examples. Never publish them, and never invent a real value: the stop points of section 8 say who gives it.

Commands are for a POSIX shell. On Windows, use Git Bash or PowerShell 7, and write `<checkout>` with forward slashes.

## The path

1. Create a new local branch in `<site>`, from the branch the human names (otherwise the default branch), and work only there.
2. Get a running service that allows the site's local origin and holds this site owner's content (section 1).
3. Get the client files from a release or a build, and copy them and their pin into the site (section 2).
4. Build the interface from the example (section 3), and do what the site owns: the disclosure, safe rendering, a page that works without the service (rule 1), accessibility, the notices and the privacy page (section 4). Read section 5 before you change the example's behaviour.
5. Merge the Content Security Policy entries, if the site has a policy (section 6).
6. Run the checks against the local service (section 7).
7. Report to the human: the branch, the pin, the checks with what you could not run, and the stop points still open (section 8). Production comes later (section 9).

Rules for the whole path:

- **Never push the site's repository, and never touch its default branch,** unless the human approves that one push (section 8). GitHub Pages and similar hosts publish on push, and the branch holds local values.
- **The site holds no secret.** It holds `<service-url>` and nothing else from the service. The Turnstile site key reaches the client through `GET /v1/health`, and the keys stay in the service's configuration.
- **Never ask the human to paste a key into the conversation, and never print `<checkout>/.env`.** It holds secrets. Read or change only the line you need: `grep '^ASKFOLIO_ALLOWED_ORIGINS=' <checkout>/.env`.
- **The site must keep working without the service** (rule 1 of the Askfolio repository's `AGENTS.md`: the portfolio never depends on the service; section 4.3). The site serves the client files itself, never the service, the chat stays hidden or disabled when the service cannot answer, and no content of the page depends on the chat.
- **Show the AI disclosure permanently wherever the chat is** (rule 13 of the Askfolio repository's `AGENTS.md`: the AI disclosure is never hidden; section 4.1).
- **Never put answer text, report fields or file paths into `innerHTML`,** or into a framework's raw-HTML escape hatch (section 4.2).
- **Do not edit the client files.** Your code goes in the site's own files.
- If your harness refuses a command or a write, report it and let the human decide. Do not work around it.

## 1. A running service and the site's origin

Follow sections 1.1 to 1.3 of the integration guide (`askfolio guide integration`): whether a service runs, starting one with `docker compose` and Cloudflare's test keys (site key `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA`), and adding `<origin>` to `ASKFOLIO_ALLOWED_ORIGINS`. Nothing differs for the headless client: it calls the same endpoints, from the page's origin.

Three points matter more here:

- **The content must be this site's owner's.** Once the service runs, read `owner.name` in `<checkout>/snapshot/manifest.json`, the snapshot it loads (the file section 3.4 reads project ids from; read only that file there). It must name the person the site belongs to, by the name or the handle the site uses. If it names someone else, or you cannot tell, stop and ask (section 8): every answer would speak for that person.
- The preflight check of section 1.3 of the integration guide is the one that tells you whether the page can open a session. A refused origin does not show as a clear error in the page: the client reports it as a `network` failure (section 5).
- Serve the page over `http://`, from `<origin>`. A page opened as `file://` has no usable origin, and browsers refuse module scripts there.

## 2. The client files

They come from the same two places as the widget's file, chosen the same way (integration guide, section 2): the GitHub release `v<version>` of the version you need, from `v0.2.0` on, when it has one (D14); otherwise a build of the checkout.

The commands of this section are POSIX shell: run them in bash (Git Bash on Windows), not PowerShell.

**From a release.** `<repo>` is the GitHub address of the Askfolio repository, as in the integration guide; no clone is needed. Download the files of the table below (the files land in the current directory), and the commit of the tag for the pin:

```sh
for f in askfolio-client.js askfolio-markdown.js askfolio-client.d.ts askfolio-markdown.d.ts askfolio-client.js.map askfolio-markdown.js.map; do
  curl -fLO "<repo>/releases/download/v<version>/$f"
done
git ls-remote <repo> 'refs/tags/v<version>^{}'   # the commit of the tag, first column, for the pin
```

Leave out the optional files you do not want. A `404` means that version has no release: build instead.

**From a build** of the checkout, as the widget is built: check out the commit you need first (the integration guide, section 2, "A build"), and check `HEAD` before the build, so that the pin names what was built.

```sh
git -C <checkout> switch --detach <commit>   # the tag or commit you need; skip it to build HEAD
git -C <checkout> rev-parse HEAD             # must print that commit
git -C <checkout> status --porcelain         # should print nothing; otherwise say so in your report
cd <checkout> && pnpm install --frozen-lockfile && pnpm build
```

This needs Node 26 and the pnpm version of `packageManager` in `<checkout>/package.json` (`npm install -g pnpm@<version>`; Node 26 bundles neither pnpm nor corepack). Run the build even if `dist` already exists: only a build at `HEAD` makes the pin below true. The files are in `<checkout>/packages/widget/dist/`.

The files, from either place:

| File | What it is | Copy it |
|---|---|---|
| `askfolio-client.js` | The client: one ES module with no import, no custom element and no visuals | Yes |
| `askfolio-markdown.js` | `renderMarkdown`, the widget's safe Markdown renderer, for the answers | Yes, unless the site shows answers as plain text |
| `askfolio-client.d.ts`, `askfolio-markdown.d.ts` | Their TypeScript declarations, self-contained | Optional: for editors and TypeScript |
| `*.js.map` | Source maps | Optional: without them, developer tools report a missing map |

- **Copy them** into the folder the site's generator copies unchanged, so that they are served at `/assets/askfolio-client.js` and `/assets/askfolio-markdown.js` (the integration guide, section 3.1, says which folder that is for plain HTML, Jekyll, Hugo, Astro and Next.js). Do not edit them and do not pass them through the site's bundler. Add `assets/askfolio-client.js -text` and `assets/askfolio-markdown.js -text` (with the files' paths in your site) to the site's `.gitattributes`, so that git never changes their line ends.
- **TypeScript.** Put each `.d.ts` next to its `.js`; an import of `/assets/askfolio-client.js` then has its types. They name DOM types (`HTMLElement`, `Blob`, `Document`), so the project needs the `DOM` library in `lib`.
- **Pin them.** Write the version and the commit in `assets/askfolio-client.js.version`, and commit it with the files:

  ```text
  @askfolio/widget <version>
  commit <commit>
  ```

  For a release, `<version>` is the release's version and `<commit>` the commit of its tag (the first column of the `ls-remote` line above). For a build, `<version>` comes from `node -p "require('<checkout>/packages/widget/package.json').version"`, `<commit>` from `git -C <checkout> rev-parse HEAD`. Both files come from the same release or the same build, so one pin covers them. The first line names the package of the repository the files come from; there is no npm package, so do not try to install one.
- **Upgrade** by repeating this section, both files together. The copies never change by themselves.

## 3. The interface

### 3.1 Where things go

The example of section 3.2 is three pieces, which you adapt to the site's design and language:

- **The markup**, a `<section id="askfolio">` that starts `hidden`: in the page or layout where the chat belongs. On a site with several pages, put it in the shared layout, or on one page with links to it. A plain HTML site has no shared layout: the markup then goes on each page that shows the chat, as for the widget (section 3.1 of the integration guide).
- **The stylesheet** and **the script**, as files in the same folder as the client files: `/assets/askfolio-assistant.css` and `/assets/askfolio-assistant.js`. Files, not inline code, so that a Content Security Policy needs no hash for them (section 6). Load them in the layout (on plain HTML, in the `<head>` of each of those pages):

  ```html
  <link rel="stylesheet" href="/assets/askfolio-assistant.css">
  <script type="module" src="/assets/askfolio-assistant.js"></script>
  ```

  The script imports the client from `/assets/askfolio-client.js` and `/assets/askfolio-markdown.js`. A site served under a sub-path (a GitHub Pages project site, for example) needs that prefix on the two `<link>`/`<script>` paths and on the two `import` paths; the generator's helpers (`relative_url`, `relURL`) cover the tags, the imports need it by hand.
- **The topic buttons**, anywhere on the site's pages (section 3.4).

Keep `<service-url>` in one place: it is `SERVICE_URL` at the top of the script, and it changes for production (section 9).

The example is in English. For a French page, translate `TEXT` and the markup; `AI_DISCLOSURE` and `OFFER_NOTICE` follow `lang` by themselves, and a report's disclaimer comes in French for an offer in French, in English otherwise. A site with one page per language keeps one markup per language and lets the script read `<html lang>`.

### 3.2 The example

The repository runs this example as a page: `examples/portfolio-demo/headless/` (section 7 says how to open it). Its markup, stylesheet and script are these three blocks, byte for byte; a test keeps them so, and runs the script against the built client.

The markup. `contact@example.com` and `/privacy/` are stop points (section 8): until the human answers, remove the contact link and leave the privacy link to a draft page. The script works without the contact link, without the topic buttons, and without the job-offer form and the report section (remove both together on a site that offers no job-offer analysis); it needs every other element that has an `id` or a class here.

```html
<section id="askfolio" aria-labelledby="askfolio-title" hidden>
  <h2 id="askfolio-title">Portfolio assistant</h2>
  <p class="askfolio-disclosure"></p>
  <p id="askfolio-topic"></p>
  <ol id="askfolio-log" role="log" aria-live="off" aria-label="Conversation"></ol>
  <p id="askfolio-status" aria-hidden="true"></p>
  <p id="askfolio-notice" hidden>
    <span class="askfolio-notice-text"></span>
    <a class="askfolio-contact" href="mailto:contact@example.com">Get in touch</a>
  </p>
  <p id="askfolio-near" hidden></p>
  <div id="askfolio-usage" hidden>
    <p></p>
    <div class="askfolio-meter" aria-hidden="true"><span></span></div>
  </div>
  <div id="askfolio-live" class="askfolio-visually-hidden" aria-live="polite"></div>
  <div id="askfolio-turnstile"></div>
  <form id="askfolio-ask">
    <p>Questions are logged anonymously to improve this assistant. Do not share sensitive
      information. <a href="/privacy/">Privacy</a></p>
    <label for="askfolio-question">Your question</label>
    <textarea id="askfolio-question" rows="3" aria-describedby="askfolio-counter"></textarea>
    <p id="askfolio-counter"></p>
    <button id="askfolio-send" type="submit">Send</button>
    <button id="askfolio-stop" type="button" hidden>Stop</button>
    <button id="askfolio-new" type="button">New conversation</button>
  </form>
  <form id="askfolio-offer">
    <h3>Job offer analysis</h3>
    <p class="askfolio-offer-notice"></p>
    <p>Paste the job offer or upload it as a PDF. The file and the text are not stored and not
      logged. <a href="/privacy/">Privacy</a></p>
    <label for="askfolio-offer-text">Job offer text</label>
    <textarea id="askfolio-offer-text" rows="6" aria-describedby="askfolio-offer-error"></textarea>
    <label for="askfolio-offer-pdf">Or upload a PDF</label>
    <input id="askfolio-offer-pdf" type="file" accept="application/pdf,.pdf"
      aria-describedby="askfolio-offer-error" />
    <p id="askfolio-offer-error"></p>
    <button id="askfolio-analyse" type="submit">Analyse</button>
  </form>
  <section id="askfolio-report" tabindex="-1" aria-label="Job offer report"></section>
</section>
```

The stylesheet:

```css
/* The site's styles for its Askfolio chat (docs/14-headless-client.md). Adapt them to the site. */
#askfolio {
  max-width: 40rem;
  margin: 2rem 0;
  padding: 1rem;
  border: 1px solid #d4d4d8;
  border-radius: 12px;
  background: #fff; /* the page's background, which the sticky disclosure takes */
}

/* A hidden part stays hidden, whatever display the site's rules give buttons or paragraphs. */
#askfolio [hidden],
[data-askfolio-scope][hidden] {
  display: none;
}

/* The AI disclosure: readable, never muted, and sticky: it stays at the top of the screen while
   any part of the chat is visible, the report and a long answer included. Under a fixed or sticky
   header, set top to the header's full height, its border included. */
.askfolio-disclosure {
  position: sticky;
  top: 0;
  z-index: 1;
  margin: 0 0 0.5rem;
  padding: 0.5rem 0;
  background: inherit;
  font-weight: 600;
}

/* A part of the chat scrolled into view (the report, when it takes the focus) stops below the
   disclosure instead of under it. */
#askfolio > * {
  scroll-margin-top: 4rem;
}

/* The log scrolls by itself, so a long conversation does not push the forms down the page. */
#askfolio-log {
  max-height: 24rem;
  overflow-y: auto;
  padding: 0;
  list-style: none;
}

#askfolio-log li {
  margin: 0.5rem 0;
  padding: 0.5rem 0.75rem;
  border-radius: 8px;
}

#askfolio-log .visitor {
  background: #dbeafe;
}

#askfolio-log .assistant {
  background: #f4f4f5;
}

#askfolio-log .note,
#askfolio-status {
  color: #3f3f46;
  font-style: italic;
}

/* The near-limit line and the visitor's share of their daily limit (shown from 50 %): a sentence,
   and a bar for the eye only. */
#askfolio-near,
#askfolio-usage {
  color: #3f3f46;
  font-size: 0.875rem;
}

#askfolio-usage p {
  margin: 0 0 0.25rem;
}

.askfolio-meter {
  height: 4px;
  border-radius: 2px;
  background: #e4e4e7;
}

.askfolio-meter span {
  display: block;
  height: 100%;
  border-radius: 2px;
  background: #52525b;
}

/* Empty except while a Turnstile challenge is shown; hidden by the script while a notice is. */
#askfolio-turnstile:empty {
  display: none;
}

#askfolio label {
  display: block;
  margin-top: 0.75rem;
}

#askfolio textarea {
  box-sizing: border-box;
  width: 100%;
  font: inherit;
}

/* Touch targets of at least 44 by 44 pixels. */
#askfolio button,
#askfolio input[type="file"],
[data-askfolio-scope] {
  min-width: 44px;
  min-height: 44px;
  font: inherit;
}

.askfolio-disclaimer {
  padding: 0.5rem 0.75rem;
  border-left: 4px solid #52525b;
}

/* Read by screen readers, not shown. */
.askfolio-visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  #askfolio * {
    scroll-behavior: auto;
    transition: none;
    animation: none;
  }
}
```

The script:

```js
// The site's own chat interface on the Askfolio headless client (docs/14-headless-client.md).
// It runs as a module: if this file or the client fails to load, nothing runs and the chat stays
// hidden, while the rest of the page works (rule 1).
import {
  AI_DISCLOSURE,
  AskfolioClient,
  messageLength,
  OFFER_NOTICE,
  offerTextLength,
} from "/assets/askfolio-client.js";
import { renderMarkdown } from "/assets/askfolio-markdown.js";

const SERVICE_URL = "http://localhost:8787"; // <service-url>; it changes for production
const LOG_KEY = "site:askfolio-log"; // the page's own copy of the messages it shows
const lang = document.documentElement.lang.startsWith("fr") ? "fr" : "en";

// Every text of the interface. Translate them for another language; the disclosure and the
// job-offer notice come from the client in English and French.
const TEXT = {
  topic: (scope) =>
    scope === "profile"
      ? "Topic: the profile"
      : scope === "all"
        ? "Topic: the profile and all projects"
        : `Topic: the project ${scope.slice("project:".length)}`,
  newTopic: (label) => `New conversation. ${label}`,
  waiting: "Waiting for the assistant…",
  searching: "Looking through the files…",
  reading: (path) => `Reading ${path}`,
  writing: "Writing the answer…",
  checking: "Checking the answer before showing it…",
  readingOffer: "Reading the job offer…",
  sources: "Sources",
  stopped: "Stopped.",
  interrupted: "The answer was interrupted.",
  failed: "The assistant is temporarily unavailable. Please try again in a moment.",
  offerFailed: "The analysis failed temporarily. Please try again in a moment.",
  expired: "Your previous conversation expired. A new one has started.",
  full: "This conversation has reached its maximum length. Your next message starts a new one.",
  humanCheck: "The human check failed. Please try again.",
  network: "The assistant cannot be reached. Check your connection and try again.",
  generic: "Something went wrong. Please try again.",
  badTopic: "This topic is not available.",
  limited: "You have reached the message limit for now. Please come back later.",
  closing: "The previous answer is still closing. Please try again in a few seconds.",
  budget: (hour) => `The assistant has reached its daily limit and will be back at ${hour}.`,
  near: (hour) => `The assistant is close to its daily limit and may pause until ${hour}.`,
  share: (percent) => `You have used ${percent}% of your daily limit.`,
  reached: (hour) => `You have reached your limit for today. You can ask again from ${hour}.`,
  unavailable: "The assistant is temporarily unavailable. Please try again in a minute.",
  tooLong: (max) => `Your message is too long (${max} characters max).`,
  offerType: "Only PDF files are accepted.",
  offerSize: (bytes) => `The file is too large (${Math.round(bytes / 104857.6) / 10} MB max).`,
  offerUnreadable: "The text of this PDF could not be read. Please paste the offer instead.",
  offerShort: "This text is too short to be a job offer.",
  offerLong: (max) => `This text is too long (${max} characters max).`,
  summary: "Summary",
  requirements: "Requirements",
  importance: { must: "Required", nice: "Nice to have" },
  match: {
    strong: "Strong match",
    partial: "Partial match",
    none: "No evidence found",
    unknown: "Cannot be assessed",
  },
  profile: "Profile",
  gaps: "Gaps",
  questions: "Questions to ask the candidate",
  truncated: "The offer was long; only its first part was analysed.",
};

const $ = (selector) => document.querySelector(selector);
const chat = $("#askfolio");
const log = $("#askfolio-log");
const status = $("#askfolio-status");
const live = $("#askfolio-live");
const notice = $("#askfolio-notice");
const near = $("#askfolio-near");
const usage = $("#askfolio-usage");
const question = $("#askfolio-question");
const counter = $("#askfolio-counter");
const offer = $("#askfolio-offer"); // null on a site without job-offer analysis
const offerText = $("#askfolio-offer-text");
const offerPdf = $("#askfolio-offer-pdf");
const offerError = $("#askfolio-offer-error");
const report = $("#askfolio-report");
const challenge = $("#askfolio-turnstile");

const client = new AskfolioClient({
  serviceUrl: SERVICE_URL,
  turnstile: { container: challenge, size: "flexible" },
});

let scope = client.conversation?.scope ?? "all"; // a page load continues the stored conversation
let turning = false; // a message or a job offer is in flight
let blocked = null; // { until } while a notice says why nothing can be sent
let timer = 0;
let checking = null; // a health check under way, after a notice
let spoken = new Set(); // the progress stages already announced in this turn
let inChat = false; // the visitor's last click or focus was in the chat

// ─── Start: only when the service can answer (rule 1) ─────────────────────────────────────────

const health = await client.health();
if (health.status !== "unavailable") {
  document.querySelector(".askfolio-disclosure").textContent = AI_DISCLOSURE[lang];
  for (const node of document.querySelectorAll(".askfolio-offer-notice")) {
    node.textContent = OFFER_NOTICE[lang];
  }
  $("#askfolio-topic").textContent = TEXT.topic(scope);
  chat.hidden = false;
  showLog(); // once shown: a hidden log cannot scroll
  for (const button of document.querySelectorAll("[data-askfolio-scope]")) button.hidden = false;
  if (health.status === "budget_exhausted") closed(health.retryAt);
  count();
}

// ─── The page's message log (the service returns no history) ─────────────────────────────────

function readLog() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(LOG_KEY));
    const valid = (item) =>
      Array.isArray(item) &&
      ["visitor", "assistant"].includes(item[0]) &&
      typeof item[1] === "string";
    // A record of another shape (another script, an older version of this one) is ignored.
    return Array.isArray(saved?.items) && saved.items.every(valid) ? saved : {};
  } catch {
    return {};
  }
}

function writeLog(value) {
  try {
    if (value === null) sessionStorage.removeItem(LOG_KEY);
    else sessionStorage.setItem(LOG_KEY, JSON.stringify(value));
  } catch {
    // Without storage, the messages are simply not shown again after a page load.
  }
}

function showLog() {
  const saved = readLog();
  if (saved.id !== undefined && saved.id === client.conversation?.id) {
    for (const [who, text] of saved.items) bubble(who, text);
    log.scrollTop = log.scrollHeight; // the latest messages in view
  } else writeLog(null); // the conversation it belonged to is gone (expired, or another tab)
}

function keep(conversationId, asked, answered) {
  if (conversationId === null) return; // not saved by the service: not shown again either
  const saved = readLog();
  const items = saved.id === conversationId ? saved.items : [];
  writeLog({ id: conversationId, items: [...items, ["visitor", asked], ["assistant", answered]] });
}

// ─── Drawing: text through textContent, answers through renderMarkdown, never innerHTML ───────

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className !== undefined) node.className = className;
  return node;
}

function bubble(who, text = "") {
  const item = log.appendChild(element("li", undefined, who));
  if (who === "assistant") item.replaceChildren(renderMarkdown(text));
  else item.textContent = text;
  return item;
}

function note(text, before = null) {
  if (text === "") return;
  const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
  log.insertBefore(element("li", text, "note"), before);
  if (before === null || atBottom) log.scrollTop = log.scrollHeight; // still following the log
  announce(text);
}

/** Scrolls the log, not the page, so that `item` is at its top. */
function reveal(item) {
  log.scrollTop += item.getBoundingClientRect().top - log.getBoundingClientRect().top;
}

function announce(text) {
  live.textContent = text;
}

function showSources(item, files) {
  if (files.length === 0) return;
  const list = element("ul");
  for (const file of files) {
    list.append(element("li", file.projectId ? `${file.path} (${file.projectId})` : file.path));
  }
  const details = element("details");
  details.append(element("summary", TEXT.sources), list);
  item.append(details);
}

function progressText({ stage, tool, path }) {
  if (stage === "writing") return TEXT.writing;
  if (stage === "verifying") return TEXT.checking;
  if (tool === "read_file" && path !== undefined) return TEXT.reading(path);
  return tool === undefined ? TEXT.readingOffer : TEXT.searching;
}

function setStatus(text, stage) {
  status.textContent = text;
  if (stage !== undefined && !spoken.has(stage)) {
    spoken.add(stage);
    announce(text);
  }
}

// ─── States: what can be sent, and the notices ────────────────────────────────────────────────

function refresh() {
  drawUsage();
  const tooLong = messageLength(question.value) > client.limits.maxMessageChars;
  $("#askfolio-send").disabled = turning || blocked !== null || tooLong;
  const analyse = $("#askfolio-analyse"); // absent without the job-offer form
  if (analyse !== null) analyse.disabled = turning || blocked !== null;
  $("#askfolio-stop").hidden = !turning;
  $("#askfolio-new").disabled = turning;
  log.setAttribute("aria-busy", String(turning));
}

/**
 * The visitor's share of their daily limit, as a gauge from 50 % (a sentence read in place and a
 * bar hidden from screen readers, never announced), and the near-limit line while nothing blocks.
 * Both come from what the service last said (`client.usage`); after 00:00 UTC both are null.
 */
function drawUsage() {
  const { visitorShare, budget, resetAt } = client.usage;
  usage.hidden = visitorShare === null || visitorShare < 50;
  if (!usage.hidden) {
    usage.querySelector("p").textContent = TEXT.share(visitorShare);
    usage.querySelector("span").style.width = `${visitorShare}%`;
  }
  near.hidden = (budget !== "near_limit" && budget !== "exhausted") || blocked !== null;
  near.textContent = near.hidden ? "" : dayLine(budget, resetAt);
}

/**
 * The line of the service's daily budget: close to its limit, or closed by the last turn. A line,
 * not a notice: only a refused request or health blocks the chat, so its answer stays reachable.
 * Both values come from the caller's one reading of `client.usage`.
 */
function dayLine(budget, resetAt) {
  return (budget === "exhausted" ? TEXT.budget : TEXT.near)(hour(resetAt));
}

/** `at` in the visitor's local time, hours and minutes: 00:00 UTC is 01:00 in Paris in winter. */
function hour(at) {
  return new Date(at).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" });
}

/** The day is closed: until 00:00 UTC, whose local hour the notice gives. */
function closed(until) {
  block(TEXT.budget(hour(client.usage.resetAt)), until);
}

/**
 * The visitor's own limit, reached: nothing can be sent until `until`, the end of the refusal's
 * retryAfter, or else 00:00 UTC (a limit learnt from the end of a turn). Returns the notice.
 */
function reached(until = client.usage.resetAt) {
  const text = TEXT.reached(hour(until));
  block(text, until); // with the contact link
  return text;
}

/**
 * After a turn, ended or failed, from its last event, read after what was just announced: the
 * visitor at 100 % gets the limit notice at once, since their next request would be refused; a
 * day reported closed gets its line (drawn by `drawUsage`), and the chat stays open. Nothing when
 * a notice already blocks.
 */
function afterTurn() {
  const { visitorShare, budget, resetAt } = client.usage; // one reading: the share and its hour
  if (blocked !== null) return;
  const said = live.textContent;
  if (visitorShare === 100) announce(`${said} ${reached(resetAt)}`);
  else if (budget === "exhausted") announce(`${said} ${dayLine(budget, resetAt)}`);
}

function block(text, until, withContact = true) {
  clearTimeout(timer); // a previous pause must not clear this notice
  blocked = { until: until ?? 0 };
  notice.hidden = false;
  challenge.hidden = true; // no challenge, nor its last state ("Success"), under the notice
  notice.querySelector(".askfolio-notice-text").textContent = text;
  const contact = notice.querySelector(".askfolio-contact"); // absent until the human gives one
  if (contact !== null) contact.hidden = !withContact;
  announce(text);
  refresh();
}

function unblock() {
  clearTimeout(timer);
  blocked = null;
  notice.hidden = true;
  challenge.hidden = false; // in the layout again before the next session is needed
  refresh();
}

/** Blocks sending for `seconds`, then enables sending without a request. */
function pause(text, seconds, withContact) {
  block(text, Date.now() + seconds * 1000, withContact);
  timer = setTimeout(unblock, seconds * 1000);
}

/**
 * If a notice is still visible after its deadline, check health on the next visitor action
 * (focus, send or topic button). Concurrent calls share one request (section 5).
 */
function recheck() {
  if (blocked === null || Date.now() < blocked.until) return Promise.resolve();
  checking ??= client.health().then((answer) => {
    checking = null;
    if (answer.status === "available") unblock();
    else if (answer.status === "budget_exhausted") closed(answer.retryAt);
    else pause(TEXT.unavailable, 60);
  });
  return checking;
}

function count() {
  const max = client.limits.maxMessageChars;
  const length = messageLength(question.value);
  counter.textContent = length > max ? TEXT.tooLong(max) : `${length}/${max}`;
  refresh();
}

/** Every failure, as something the visitor sees. `say` writes a one-line message. */
function fail(error, say, failed = TEXT.failed) {
  switch (error.kind) {
    case "aborted":
      return say(TEXT.stopped);
    case "busy":
      return; // Send and Analyse are disabled during a turn
    case "input":
      return say(inputText(error));
    case "turnstile":
      return say(TEXT.humanCheck);
    case "unavailable":
      return error.status === "budget_exhausted"
        ? closed(Date.now() + 3_600_000)
        : pause(TEXT.unavailable, 60);
    case "network":
      return say(TEXT.network);
    case "dropped":
      return say(TEXT.interrupted);
    case "stream":
      return say(error.code === "service_unavailable" ? failed : TEXT.interrupted);
    case "http":
      if (error.code === "rate_limited" && error.limit === "visitor_daily_budget") {
        // The service's own word on when to send again: usually 00:00 UTC, sooner when the
        // refusal was written before that hour and is read after it.
        return reached(
          error.retryAfter === null ? undefined : Date.now() + error.retryAfter * 1000,
        );
      }
      if (error.code === "rate_limited") {
        // Several causes, one code, and the response does not say which (but for the visitor's
        // daily limit, above). A Retry-After of five
        // seconds or less is usually the service busy for a few seconds (a stream still closing
        // after a stop, the service full, turns in flight finishing), but a quota five seconds
        // from its reset gives the same response. Either way: a short wait, then send again.
        const seconds = error.retryAfter ?? 60;
        return seconds <= 5 ? pause(TEXT.closing, seconds, false) : pause(TEXT.limited, seconds);
      }
      if (error.code === "budget_exhausted") {
        return closed(Date.now() + (error.retryAfter ?? 3600) * 1000);
      }
      if (error.code === "service_unavailable") return pause(TEXT.unavailable, 60);
      if (error.code === "conversation_limit") {
        client.newConversation();
        return say(TEXT.full);
      }
      if (error.code === "invalid_scope") return say(TEXT.badTopic);
      return say(TEXT.generic);
  }
}

function inputText({ code, limit }) {
  if (code === "message_too_long") return TEXT.tooLong(limit);
  if (code === "offer_text_too_short") return TEXT.offerShort;
  if (code === "offer_text_too_long") return TEXT.offerLong(limit);
  if (code === "offer_pdf_type") return TEXT.offerType;
  if (code === "offer_pdf_too_large") return TEXT.offerSize(limit);
  if (code === "invalid_scope") return TEXT.badTopic;
  return ""; // message_empty: nothing to say
}

// ─── Coming back to the chat, or opening it on a topic ────────────────────────────────────────

chat.addEventListener("focusin", recheck); // with or without topic buttons

document.addEventListener("click", async (event) => {
  const button = event.target.closest?.("[data-askfolio-scope]");
  if (button === null || button === undefined || chat.hidden) return;
  await recheck();
  const next = button.dataset.askfolioScope;
  if (next !== scope) {
    if (log.children.length > 0) note(TEXT.newTopic(TEXT.topic(next)));
    scope = next; // the client starts a new conversation when the scope changes
    $("#askfolio-topic").textContent = TEXT.topic(scope);
  }
  const draft = button.dataset.askfolioDraft;
  if (draft !== undefined && question.value === "") question.value = draft; // never sent by itself
  count();
  chat.scrollIntoView({ block: "nearest" });
  question.focus();
});

// ─── A chat turn ──────────────────────────────────────────────────────────────────────────────

question.addEventListener("focus", async () => {
  await recheck(); // the health check a notice may need comes first
  if (client.session !== null || blocked !== null) return;
  const result = await client.connect(); // Turnstile runs while the visitor types
  if (result.ok) return count(); // the session's limits replace the defaults
  if (result.error.kind !== "aborted" && !turning) fail(result.error, note);
});

question.addEventListener("input", count);

question.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $("#askfolio-ask").requestSubmit();
  }
});

$("#askfolio-stop").addEventListener("click", () => client.stop());

$("#askfolio-new").addEventListener("click", () => {
  client.newConversation();
  writeLog(null);
  log.replaceChildren();
});

$("#askfolio-ask").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (blocked !== null) await recheck(); // Enter, the focus in the field since the notice showed
  const asked = question.value;
  const length = messageLength(asked);
  if (turning || blocked !== null || length === 0 || length > client.limits.maxMessageChars) return;
  question.value = ""; // cleared now: what the visitor types during the turn is kept
  count();
  const sent = bubble("visitor", asked);
  const answer = bubble("assistant");
  log.scrollTop = log.scrollHeight; // the question in view, its answer below it
  let frame = 0;
  let draw = null;
  let final = false;
  turning = true;
  spoken = new Set();
  refresh();
  setStatus(TEXT.waiting);
  const result = await client.sendMessage({
    scope,
    message: asked,
    onText: (text, isFinal) => {
      // The whole text so far: replace what is shown, never append. The final text wins.
      setStatus("");
      cancelAnimationFrame(frame);
      draw = () => {
        const following = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
        answer.replaceChildren(renderMarkdown(text));
        if (following) reveal(sent); // until the question reaches the top; never once scrolled
      };
      if (isFinal) {
        final = true;
        draw();
        draw = null;
      } else frame = requestAnimationFrame(draw);
    },
    onProgress: (progress) => setStatus(progressText(progress), progress.stage),
    onConversationExpired: () => note(TEXT.expired, answer),
  });
  cancelAnimationFrame(frame); // no late frame: what streamed is drawn now, above any notice
  draw?.();
  turning = false;
  setStatus("");
  count(); // the send may have opened or renewed the session: its limits apply
  if (result.ok) {
    announce(answer.textContent); // the answer as text, before its sources are added
    showSources(answer, result.value.sources);
    keep(result.value.conversationId, asked, result.value.text);
    afterTurn(); // this answer may have used the rest of the visitor's limit, or of the day
    return;
  }
  if (answer.childNodes.length === 0) answer.remove(); // nothing arrived: no empty bubble
  fail(result.error, note);
  if (!final && question.value === "") {
    question.value = asked; // back in the input to send again, unless they typed since
    count();
  }
  afterTurn(); // a failed turn's last event may say a limit was reached: no retry then
});

// ─── A job offer ──────────────────────────────────────────────────────────────────────────────

// Refusals the visitor must act on: the file cannot work, so it is dropped.
const REFUSED_OFFER = {
  payload_too_large: () => TEXT.offerSize(client.limits.jobOfferMaxPdfBytes),
  unsupported_media_type: () => TEXT.offerType,
  document_unreadable: () => TEXT.offerUnreadable,
};

function dropFile() {
  offerPdf.value = "";
  offerText.disabled = false;
}

/** An offer error under the form, announced when it appears (`""` clears it). */
function offerProblem(text) {
  offerError.textContent = text;
  if (text !== "") announce(text);
}

// Where the visitor last clicked or moved the focus: the report takes the focus only from the chat.
for (const type of ["pointerdown", "focusin"]) {
  document.addEventListener(type, (event) => {
    inChat = chat.contains(event.target);
  });
}

// The job-offer form is optional: without it, `?.` skips its three listeners.
offerPdf?.addEventListener("change", async () => {
  const file = offerPdf.files[0];
  offerText.disabled = file !== undefined; // a file replaces the text
  const problem = file === undefined ? null : await client.checkOffer({ pdf: file });
  if (problem !== null) dropFile();
  offerProblem(problem === null ? "" : inputText(problem));
});

offerText?.addEventListener("input", () => {
  const max = client.limits.jobOfferMaxTextChars;
  const text = offerTextLength(offerText.value) > max ? TEXT.offerLong(max) : "";
  if (text !== offerError.textContent) offerProblem(text); // once, not at every key
});

offer?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (turning || blocked !== null) return;
  const file = offerPdf.files[0];
  const text = offerText.value;
  offerError.textContent = "";
  turning = true;
  spoken = new Set();
  refresh();
  report.setAttribute("aria-busy", "true");
  setStatus(TEXT.readingOffer);
  const result = await client.sendOffer({
    ...(file === undefined ? { text } : { pdf: file }),
    onProgress: (progress) => setStatus(progressText(progress), progress.stage),
  });
  turning = false;
  setStatus("");
  report.setAttribute("aria-busy", "false");
  count(); // as after a message: the session's limits apply
  // The fields stayed editable: drop only what was sent, never what the visitor typed or picked
  // during the analysis.
  const sentFile = file !== undefined && offerPdf.files[0] === file;
  if (!result.ok) {
    const refused = result.error.kind === "http" ? REFUSED_OFFER[result.error.code] : undefined;
    if (refused === undefined) {
      fail(result.error, offerProblem, TEXT.offerFailed);
      return afterTurn();
    }
    if (sentFile) dropFile();
    return offerProblem(refused());
  }
  if (offerText.value === text) offerText.value = ""; // the offer sent leaves the page; the
  if (sentFile) dropFile(); // service stores none either
  // The report takes the focus only while the chat is on screen: not once scrolled away. Measured
  // before the report is drawn, which may bring the chat's end back on screen.
  const box = chat.getBoundingClientRect();
  const onScreen = box.bottom >= 0 && box.top <= window.innerHeight;
  showReport(result.value);
  afterTurn();
  const active = document.activeElement;
  const typing = active?.matches?.("textarea, input") && active.value !== "";
  // The body has the focus when the disabled Analyse button dropped it, or after a click elsewhere.
  const stayed = chat.contains(active) || (active === document.body && inChat);
  if (onScreen && stayed && !typing) report.focus();
});

function showReport(outcome) {
  if (outcome.kind === "refused") {
    report.replaceChildren(element("p", outcome.text));
    return announce(outcome.text);
  }
  const { disclaimer, summary, requirements, gaps, questionsForCandidate, input } = outcome.report;
  const heading = (text) =>
    Object.assign(element("h4", text), { lang: document.documentElement.lang });
  const list = (lines) => {
    const node = element("ul");
    for (const line of lines) node.append(line instanceof Node ? line : element("li", line));
    return node;
  };
  const rows = requirements.map((item) => {
    const row = element("li", `${item.requirement}: ${TEXT.importance[item.importance]}, `);
    row.append(element("strong", TEXT.match[item.match]));
    const evidence = item.evidence.map((proof) => {
      const where = proof.projectId === "profile" ? TEXT.profile : proof.projectId;
      const files = proof.files?.length ? ` (${proof.files.join(", ")})` : "";
      return element("li", `${where}: ${proof.description}${files}`);
    });
    if (evidence.length > 0) row.append(list(evidence));
    return row;
  });
  report.lang = outcome.report.language; // the report is written in the offer's language
  report.replaceChildren(
    element("p", disclaimer, "askfolio-disclaimer"), // first, always
    heading(TEXT.summary),
    element("p", summary),
    heading(TEXT.requirements),
    list(rows),
    ...(gaps.length > 0 ? [heading(TEXT.gaps), list(gaps)] : []),
    ...(questionsForCandidate.length > 0
      ? [heading(TEXT.questions), list(questionsForCandidate)]
      : []),
    ...(input.truncated ? [element("p", TEXT.truncated)] : []),
  );
  announce(summary);
}
```

### 3.3 How the example works

Keep these points when you adapt it; each one is there for a reason the client cannot handle for you.

- **Health first, and nothing shown before.** The section and the topic buttons start `hidden`. The script calls `health()` once at load: `unavailable` leaves everything hidden; `budget_exhausted` shows the chat with the budget notice and Send disabled; `available` shows it. The budget notice gives the visitor's local hour of 00:00 UTC (`client.usage.resetAt`), formatted with `toLocaleTimeString` in the page's language. If the script or the client fails to load, nothing runs and everything stays hidden.
- **Back after a notice.** The unavailable notice clears itself after one minute. Like a rate limit without `limit`, it enables sending again without a request, even if the focus stays in the question field. If the service is still unavailable, the next attempt brings the notice back. For a notice still visible after its deadline (the service's budget or the visitor's daily limit, for example), the next focus in the chat, send or topic button calls `health()`. An available service clears the notice, an exhausted budget sets a new deadline and an unavailable service starts the one-minute pause (section 5).
- **The visitor's share and the service's budget.** After health, a session, each message and each job offer, `client.usage` says what the service last said (section 5). `drawUsage`, called with every refresh of the controls, shows two things under the notice:
  - From a share of 50 %, the gauge: the sentence "You have used 62% of your daily limit." and a thin bar, hidden from screen readers (`aria-hidden`), never announced; below 50 nothing.
  - While the budget is `near_limit` and no notice shows, one discreet line: "The assistant is close to its daily limit and may pause until 01:00." with the local hour of 00:00 UTC; it blocks nothing.

  At 100, after the answer or the report (or after a failed turn whose last event said so), and on a `rate_limited` that carries `limit`, the limit notice: "You have reached your limit for today. You can ask again from 01:00.", with the contact link, Send and Analyse disabled until 00:00 UTC (after a refusal, until the end of its `retryAfter`, which runs to that hour), then a health check on the next visitor action. Both are learnt from the response that carries it, not from a request refused afterwards; after a failed turn the failure message is read before the limit notice.

  A turn whose last event says the budget is `exhausted` shows the budget's line in the place of the near-limit line, read after the answer, and blocks nothing: the chat stays open with the answer, and only a refused request (`budget_exhausted`) or health shows the budget notice that disables sending. The share is the visitor's own, not what remains: the day can still close at a lower share, with the budget notice. A response without a share shows no gauge. A response to a request sent before 00:00 UTC and read after it adds nothing to `client.usage` (section 5): such an answer gives no notice of its own, and such a refusal carries the `retryAfter` the service wrote before that hour, which is how long its notice lasts.
- **The session and Turnstile.** The client loads Cloudflare's script only when a session is needed, never at load. The script calls `connect()` when the question field gets the focus, so the check runs while the visitor types; a send connects by itself otherwise. Once the session exists, the script counts again, there and after each message or job offer, which may have opened or renewed the session: the session's limits replace the defaults the counter and Send used until then. The challenge is drawn in `#askfolio-turnstile`, which must stay in the layout (not inside a `hidden` or `display: none` parent) whenever Send can be pressed: a session may be renewed during any send. The script hides it only while a notice disables sending, so that the last state of a challenge ("Success") does not show under the notice, and shows it again when the notice is lifted. `size: "flexible"` fills the container's width. With the test keys, the challenge is visible and passes by itself, and passes even in a hidden container, so the local checks cannot show that mistake; a real challenge may need the visitor's click. Cloudflare writes the challenge in the browser's language, not the page's `lang`.
- **A streamed turn.** `onText` gives the whole text so far, never a piece: replace what is shown, never append. Its last call has `final: true` and the authoritative text, which may differ from what streamed (a turn that switched to checked mode mid-way streamed only a prefix). Drawing at most once per animation frame keeps long answers fast; after the turn, the pending frame is cancelled and the last text drawn at once (`draw?.()`), so a notice never lands above text that is drawn late. The log scrolls by itself: a new question comes into view with its answer below it, the log follows the answer until the question reaches its top and stops following once the visitor scrolls it, a note written above the answer (an expired conversation) leaves a log that was at its bottom there, so that it still follows, and a page load shows the latest messages.
- **One turn at a time.** The service allows one open stream per session. The script disables Send and Analyse while `turning` is set, clears the question field when the question is sent (what the visitor types during the turn is kept), and puts the question back after a failure unless the field holds something new or the final text had arrived.
- **Stop.** The Stop button calls `stop()`; the turn resolves to `aborted`, shown as "Stopped." Section 5 lists what a stop means.
- **The conversation across page loads.** The client keeps the session and the conversation id in `sessionStorage`, so a page load in the same tab continues them with no new Turnstile check. Askfolio returns no history, so the page keeps its own copy of the messages it shows, under its own key, tied to the conversation id, and draws them again only when that id is still `client.conversation.id`. A turn that was not saved (`conversationId: null`) is not kept. A stored record of another shape is ignored, never thrown on: the page's own storage must not stop the chat from starting (rule 1).
- **An expired conversation.** When the session or the conversation is gone (expired, purged, or the service restarted), the client resends the message once in a new conversation and calls `onConversationExpired` first; the script writes a note before the new answer. After a page load, a conversation that no longer matches is simply not drawn.
- **Topics.** A topic button sets the scope and puts its draft in the field, never sent until the visitor sends it. A new scope starts a new conversation (the client does that), and the script writes a divider.
- **A job offer.** The text or the PDF is checked with `checkOffer()` as soon as the visitor types or picks a file, so the error shows, and is announced, before sending; `sendOffer()` checks again. A file the service refuses (too large, not a PDF, unreadable) is dropped, so the visitor pastes the text instead. The form shows `OFFER_NOTICE`, the notice before an analysis; the report is drawn with `textContent` only, its own disclaimer first. The fields stay editable during the analysis: after the report, the script clears the offer that was sent, and keeps what the visitor typed or picked meanwhile.
- **Every failure has something to show.** One function, `fail`, maps each error to a note, an inline message or a notice:

| Error | The example shows | Why |
|---|---|---|
| `aborted` | "Stopped." | The visitor pressed Stop. |
| `busy` | nothing | Send is disabled during a turn; a second send is refused without a request. |
| `input` | the inline message of its `code`, with its `limit` | A client-side check refused it; nothing was sent. |
| `turnstile` | "The human check failed. Please try again." | The next send resets the challenge. Cloudflare's own message shows in the container. |
| `unavailable` | the unavailable notice with the contact link for one minute, or the budget notice for `budget_exhausted` | The health check before session creation failed or reported an exhausted budget. The one-minute pause ends without a request. For an exhausted budget, check health again on a visitor action after an hour. |
| `network` | "The assistant cannot be reached…" | Offline, service down, `connect-src` blocked, or the origin not allowed (section 5). |
| `stream` `service_unavailable` | "The assistant is temporarily unavailable. Please try again in a moment." For a job offer, "The analysis failed temporarily. Please try again in a moment." | The stream opened with HTTP 200, then the service sent `error` and `done` with status `error`. The provider failed, the deadline passed or the judge could not check an answer. The turn was not saved. Any text already shown stays above the note. This failure alone does not pause sending. |
| `dropped`, other `stream` codes | "The answer was interrupted." under what arrived | The stream ended early or the service reported another error. A dropped turn may have been saved (section 5). Let the visitor decide whether to resend. |
| `http` `rate_limited` with `limit` | the visitor's limit notice with the local hour of 00:00 UTC, and the contact link, Send disabled until the end of `retryAfter` (00:00 UTC without it) | The visitor's spend of the day reached their ceiling (`ASKFOLIO_VISITOR_DAILY_BUDGET_USD`); `retryAfter` runs to 00:00 UTC. It is the service's own word: a refusal written just before that hour and read just after it carries a `retryAfter` of a second or so, where `client.usage.resetAt` would block the visitor for a day. Other visitors are still served. |
| `http` `rate_limited` | a notice with Send disabled for `retryAfter` seconds (60 without it), then enabled again | A `retryAfter` of 5 or less is a short wait: usually the service busy for a few seconds (a stream still closing after a stop, the service full, or turns in flight finishing that hold the rest of the day's budget), possibly a quota about to reset; the response does not say which. No contact link. Otherwise a quota. |
| `http` `budget_exhausted` | the budget notice with the local hour of 00:00 UTC, and the contact link | Back after 00:00 UTC. |
| `http` `service_unavailable` | "The assistant is temporarily unavailable. Please try again in a minute." with the contact link | The request failed before a stream opened. Send and Analyse pause for one minute, then resume without a request. |
| `http` `conversation_limit` | a note; `newConversation()` | The next message starts a new conversation. |
| `http` `invalid_scope` | "This topic is not available." | A project id the snapshot does not hold (section 3.4). |
| `http` `payload_too_large`, `unsupported_media_type`, `document_unreadable` (job offer) | the inline offer message; the file dropped | The visitor must change the offer before sending again. |
| any other `http` code | "Something went wrong. Please try again." | |

  After a stream failure, restore the question unless the visitor has typed something new or the final text arrived. Never resend it automatically.

  Map codes to your own text; never show the service's error `message`, which is English and not meant for visitors.

### 3.4 Topics and project ids

A conversation has one scope: `profile`, `all`, or `project:<id>`. A topic button is any element with `data-askfolio-scope` and, optionally, `data-askfolio-draft` (write the draft in the page's language). They start `hidden`; the script shows them when the chat shows, and handles their clicks wherever they are:

```html
<button type="button" data-askfolio-scope="all" hidden>Ask about everything</button>
<button type="button" data-askfolio-scope="profile" hidden>Ask about my background</button>
<button type="button" data-askfolio-scope="project:billing-engine"
  data-askfolio-draft="What was the hardest technical problem in this project?" hidden>Ask about this project</button>
```

Project ids come from the snapshot the service loaded, never from the site's own names: section 3.3 of the integration guide says where to read them (`<checkout>/snapshot/manifest.json`, `projects[].id`) and how to match them with the site's projects. Ask the human when the match is not evident; never guess an id. A well-formed id the snapshot does not hold passes the client's check and fails at the first question with `invalid_scope`. The scope `all` answers about the profile and every project; a visitor starts there, before any topic button.

The scope a visitor picks stays: on the page, and on the next pages once they have sent a question (the client keeps it with the conversation). So a page that offers any topic button offers the `all` one too: without it, a visitor who picked the profile or a project has no way back to the whole portfolio.

### 3.5 Frameworks and single-page sites

- **One client per page.** Create it once, in module scope or in a store, not per render: it holds the session, and two clients on one page would each run Turnstile. On a site with several static pages, each page creates its own, and `sessionStorage` carries the session from one to the next.
- **In the browser only.** The client imports under Node without making a request, so a server-side render may import it, but construct it and call it in the browser (an effect, `onMount`, a client component). Turnstile needs a document.
- **Unmount.** If the chat component can unmount while the page stays, call `destroy()` then: it stops the turn, removes the challenge and keeps the stored session for the next client. A full page load needs no call.
- **Rendering answers.** `renderMarkdown` returns a DOM fragment; insert it through a ref, never through raw HTML. In React:

  ```jsx
  function Answer({ text }) {
    const ref = useRef(null);
    useEffect(() => { ref.current?.replaceChildren(renderMarkdown(text)); }, [text]);
    return <div ref={ref} />;
  }
  ```

  The same holds in Vue (a template ref, never `v-html`), Svelte (`bind:this`, never `{@html}`) and Angular (`ElementRef`, never `[innerHTML]`).
- **Outside a browser** (tests, a Node script): pass `turnstile: { getToken }` instead of a container and a `fetch` that adds an `Origin` header the service allows, since Node sends none. With the test keys, `getToken` may return the dummy token `XXXX.DUMMY.TOKEN.XXXX`. Node 26 has a global `sessionStorage` that lives as long as the process; `storage: "memory"` or a store of your own also works.

## 4. What you own

Askfolio guarantees what its own code can: loading the client makes no request and cannot break the page, failures come back as results, never as exceptions, the client reports the service's state, exports the official disclosure, and refuses a job-offer report without its disclaimer. What the interface does with them is the site's responsibility, and nothing in the service or the client checks it (D13).

### 4.1 The AI disclosure and the job-offer disclaimer

- **The AI disclosure** (EU AI Act article 50, `docs/06-security-and-abuse.md` section 10). Show `AI_DISCLOSURE[lang]` permanently wherever the chat is visible: "AI assistant. Answers may contain mistakes." or "Assistant IA. Les réponses peuvent contenir des erreurs.", in the page's language, in every state, next to the conversation and above the job-offer form. Keep it in view while the visitor reads, a long answer or a report included: in the example it is `position: sticky` at the top of the chat's section, so it stays at the top of the screen while any part of the chat is visible (under a fixed or sticky header, set its `top` to the header's full height, its border included). Draw it in the page's main text colour, never muted, transparent or smaller than the answers. You may say more next to it, not less. The visitor can never close or hide it, unlike the notices of section 4.5.
- **The job-offer notice.** Next to the job-offer form, before any report exists, show `OFFER_NOTICE[lang]`, in the future tense: "The analysis will be generated by an AI assistant from the content of this portfolio. It may be incomplete or wrong and must be reviewed by a human. It is not an assessment of the candidate and does not replace an interview." (French: "L'analyse sera générée par un assistant IA…"). You may write your own text there instead, if it says the same four things: the analysis is AI-generated, gives no score or ranking of the candidate, may be wrong, and must be reviewed by a human.
- **The report's disclaimer.** Every report carries it in `report.disclaimer`, in the past tense ("This analysis was generated by…"; `OFFER_DISCLAIMER` holds the same texts): in French when the offer's language is French, in English for any other language. Show it first, above the summary. The client refuses a report without it (`dropped`, `invalid_event`), so a report you receive always has one.
- The visitor may close the job-offer notice and the report's disclaimer once seen, under the conditions of section 4.5.

### 4.2 Safe rendering

Answers are Markdown written by a model, and models can be steered by what they read: treat every string from the service as untrusted. The widget draws them inside a Shadow DOM with its own sanitiser; on your page, a misuse is a script-injection hole on the site itself (T11 of `docs/06-security-and-abuse.md`).

- **Answers:** `renderMarkdown(text)` from `askfolio-markdown.js`. It builds a fragment of allowlisted elements and text nodes only (paragraphs, emphasis, code, lists, quotes, tables, `h3` to `h6`, links), with no raw HTML, no images, no attributes but `href` on `http(s)` links (opened in a new tab with `rel="noopener noreferrer nofollow"`) and `start` on ordered lists. Insert it with `replaceChildren` or `append`. Or show the answer as text, with `textContent`.
- **Everything else** (a refusal, the report's fields, source paths, progress paths, your own notes): `textContent`, or a framework's normal text binding.
- **Never** `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `dangerouslySetInnerHTML`, `v-html`, `{@html}` or `[innerHTML]` with any of them, and never a Markdown library of your own that outputs HTML strings.
- Style the fragment through your own CSS on the container (`#askfolio-log .assistant p`, …): it carries no class and no style.

### 4.3 The site works without the service

Rule 1 of Askfolio. The client guarantees its part; the page does the rest:

- Serve `askfolio-client.js` and `askfolio-markdown.js` from the site itself, never from the service or a third-party CDN.
- Load your script as a module, so that a file that fails to load stops only that script. Start the chat and its buttons `hidden`, so that a page whose script did not run, or whose service did not answer, shows nothing of the chat.
- Call `health()` at load, and show the chat only when it says `available` (or, as the example does, with the budget notice when it says `budget_exhausted`). Disable sending when a later failure says the service cannot serve.
- Make no content of the page depend on the chat: no text that only the assistant gives, no navigation through it.
- Make no request in a loop: the client never retries on its own except the one documented resend, and the page should call `health()` again only on a visitor's action (section 5).

### 4.4 Accessibility

The widget does these for its integrator (`docs/08-widget.md` section 11). With the headless client, they are the interface's duties:

- **Announcements.** Put the messages in an element with `role="log"`, and announce through one visually hidden `aria-live="polite"` region: the final answer once, as text (not each streamed piece), the progress labels at most once per stage per turn, and every notice or error when it appears. Give the log `aria-live="off"`, so that it is not announced a second time, and `aria-busy="true"` during a turn.
- **Focus.** A topic button moves the focus to the question field. After a report, move the focus to the report (`tabindex="-1"`) when the visitor is still in the chat and the chat is still on screen: the focus is there, or it fell to the page's body while their last click or focus was in the chat (a focused button that becomes disabled, such as Analyse during the analysis, drops the focus to the body). Look at where the chat is before you draw the report, which makes it taller. Leave it where it is when they clicked or moved the focus elsewhere on the page meanwhile, scrolled the chat off the screen, or are typing in a field. If your chat is a modal dialog, it also needs `role="dialog"`, `aria-modal="true"`, a label, the focus trapped inside, Escape to close, and the focus returned to the opener on close; the example is not modal and needs none of that.
- **The share.** Show the gauge as a sentence read in place, with any bar hidden from screen readers (`aria-hidden="true"`), outside the live region: it changes after each answer and must not be announced each time. The limit notice at 100 is a notice: announce it, after the answer that reached the limit, in the same announcement (the example reads the answer, then the notice).
- **Keyboard.** Enter sends, Shift+Enter inserts a newline, and an IME composition is not interrupted (`event.isComposing`). Every control works with the keyboard alone.
- **Labels.** Every field has a visible `<label>`; the counter is tied to the question field, and the offer's error to the offer fields, with `aria-describedby`; buttons have text.
- **Sizes and colours.** Touch targets of at least 44×44 pixels; text and the disclosure meeting WCAG AA contrast (4.5:1).
- **Motion.** Disable animations and smooth scrolling under `prefers-reduced-motion: reduce`.

### 4.5 Notices, storage and the privacy page

The site displays these notices; the client gives no text but the disclosure, the job-offer notice and the report's disclaimer:

- the AI disclosure (section 4.1);
- the privacy notice, above the question field of an empty conversation, with a link to the privacy page: "Questions are logged anonymously to improve this assistant. Do not share sensitive information.";
- next to the job-offer form: the job-offer notice (section 4.1), and the statement that the file and the text are not stored and not logged, with the same link. Do not repeat the privacy notice's first sentence there: the text of an offer is never logged;
- the report's disclaimer (section 4.1);
- a contact link where the chat cannot serve: unavailable, budget exhausted, limit reached (a quota, or the visitor's daily limit). The address is a stop point (section 8): until the human gives it, the markup has no contact link and the notices appear without one, which is the expected result of the checks.

**Notices the visitor may close.** Your interface may let the visitor close the privacy notice, the job-offer notice and the report's disclaimer, for the session or persistently, on two conditions: the visitor has seen the notice once, and a persistent closing comes from an explicit choice of theirs (for example an "OK" button and a "Do not show again" button). The AI disclosure is not one of them: it stays in view wherever the chat is, and can never be closed. When the privacy notice is closed, the visitor must still find a link to the privacy page: keep one in the chat, unless the page already shows one elsewhere (its footer, for example), which is enough. Closing changes only what your page shows: the client still refuses a report without its disclaimer. Remembering the choice writes to the visitor's browser, so it belongs in the storage list below. The example keeps every notice shown, which is always allowed. `docs/06-security-and-abuse.md` section 10 records this rule.

The privacy page is the site's, and the owner is the data controller: the list of section 4.4 of the integration guide applies as it is. Add what the headless client stores on the visitor's device, which the widget does not:

- the client, in `sessionStorage`, under the key `askfolio:session:<service-url>`: the session token, its expiry, the session's limits, the current conversation id and its scope. Purpose: continuing the session and the conversation on another page of the site in the same tab. Duration: until the tab is closed, and the token is useless once the session ends: two hours after it was created by default, or the length the owner set (`ASKFOLIO_SESSION_TTL_SECONDS`);
- the page, if it keeps its messages as the example does (key `site:askfolio-log`): the visitor's questions and the answers, for the same purpose and the same duration;
- the page, if it remembers that the visitor closed a notice: which notice was closed. Purpose: not showing it again. Duration: in `sessionStorage`, until the tab is closed; in `localStorage`, it outlives the tab and stays until the visitor clears the site's data, unless your page sets an end: state which.

`docs/06-security-and-abuse.md` section 10 states the legal facts: the rule on storage on a visitor's device covers `sessionStorage` and `localStorage`; the exemption for storage strictly necessary to a service the visitor asked for exists, and the token and the conversation id resemble the authorities' examples of exempt storage, while the stored text of the messages is not directly addressed by them. Whether a consent banner is needed is for the owner, as controller, to conclude for their site: do not decide it, and do not write that none is needed (section 8). Mentioning the storage in the privacy page is recommended either way. The page may also keep no messages and remember no closing (`storage: "memory"` for the client, no log): then nothing is stored, and each page load starts over.

## 5. Behaviour to know

What the client does that you cannot guess. Section 10 has the full declarations.

- **Results, never exceptions.** No method throws and no promise rejects. Branch on `result.ok`, then on `result.error.kind`. A callback of yours that throws is logged with `console.error` (prefix `[askfolio-client]`) and ignored.
- **One turn at a time.** A message and a job offer share one turn per client. A send during a turn resolves at once to `busy`, without a request. `client.busy` says whether a turn is in flight.
- **`stop()`** ends the turn in flight, which resolves to `aborted`. Three consequences: its quota is spent; a turn stopped before its final text was not saved, so the conversation does not contain it (one stopped after `onText(…, true)` may be saved); and the service frees the session's stream only when it sees the connection close, so a send right after a stop may get `rate_limited` with a `retryAfter` of 5 seconds.
- **What a drop saves.** A stream that ends before its last event is `dropped` (silent for 45 seconds, keepalives included; closed early; or an event the client cannot read). The service saves a turn once its final text is sent, just before the last event: a drop before the final text leaves nothing saved, a drop after it may leave the turn saved. Either way the client does not learn the conversation id of a first turn, so the next message starts a new conversation. There is no resume of a dropped stream, and never resend by yourself: let the visitor decide.
- **Quota.** A request the service admits spends one message (or one job offer) of the session's and the visitor's quotas, whatever happens next; one it refuses before admission (`401`, `404`, `409`, `429`, `503`) spends none. The client cannot tell how much is left: do not count down from the number of sends. `client.limits` gives the limits themselves (the service's defaults before a session).
- **The visitor's share and the service's budget (`client.usage`).** The service sends both in the session response, at the end of each message and job offer, and in its refusals; health sends `budget`. `visitorShare` is the visitor's spend of the UTC day over their ceiling, a whole percentage: 100 only when the ceiling is reached, and then the next request is refused (`rate_limited` with `limit: "visitor_daily_budget"`, `retryAfter` until 00:00 UTC). `budget` is the service's daily budget in three states: `ok`, `near_limit` from 75 % of it, `exhausted`. Neither is an amount. `resetAt` is the next 00:00 UTC: write it as a local hour. The client keeps both in memory only: a page load forgets them until the service speaks again, and after 00:00 UTC both read `null`. What a response says is of the UTC day its request was sent, by the visitor's clock: a response to a request sent before 00:00 UTC and read at or after it (an answer, a session, a refusal or health that arrives just after that hour) changes neither field and leaves what the client holds, since the service may have counted the day before; the rest of the response is used as usual. After a refusal, wait its `retryAfter`, not `resetAt`. A visitor is an address for a day, not a session: another tab or another page of the same visitor shares the share.
- **What the client does not know, it does not break on** (`03-api-contract.md` section 1). It ignores a field it does not know, and reads a `budget` value it does not know as `ok`, in health, the session response and the end of a turn alike. Do the same in your own code: treat any `budget` other than `near_limit` and `exhausted` as `ok`.
- **`rate_limited` merges several causes**: the service busy for a few seconds (`retryAfter` 5): a stream already open on the session, the service full, or turns in flight holding what remains of the day's budget until they finish (the day is not over: send again after `retryAfter`, on a message or a session creation alike); a quota of the session (`retryAfter` until the hour ends, or until the session expires for its whole-life quota); a quota of the visitor's address (`retryAfter` until the hour or the day ends; session creation has one too); the visitor's daily spend ceiling, the one cause the response names (`limit: "visitor_daily_budget"`, `retryAfter` until 00:00 UTC, on a session creation, a message or a job offer). Otherwise `retryAfter` says when to send again, not which cause applied: 5 seconds is usually the service busy, but a quota can have 5 seconds left, and since concurrency and quotas are checked before the budget, a visitor stopped by them gets `rate_limited` even on a day whose budget is spent. It is `null` when the service sent none.
- **A refused origin is a `network` error.** The service refuses the CORS preflight of an origin missing from `ASKFOLIO_ALLOWED_ORIGINS` without CORS headers, and the browser hides its answer. Health needs no preflight, so `health()` says `available` while `connect()` fails with `network`: run the preflight check of section 1.3 of the integration guide. A Content Security Policy that blocks `<service-url>` in `connect-src` looks the same, with a violation in the console.
- **One automatic resend.** On `401` (the session is gone), the client creates a new session (a new Turnstile check, usually invisible) and resends once, in a new conversation; on `404` (the conversation is gone) it resends once in a new conversation. When the message continued a conversation, `onConversationExpired` is called before the new answer. A job offer is resent once after a `401`. Nothing else is retried.
- **No history.** No endpoint returns a conversation's messages. The service keeps the context the assistant uses; the page keeps what it shows (section 3.3).
- **The session's life is fixed: two hours by default.** It does not slide with activity, and the owner may have set another length (`ASKFOLIO_SESSION_TTL_SECONDS`). After it ends, the next send gets a new session and a new conversation through the resend above. A stored session that ends within a minute is not restored at a page load.
- **`sessionStorage` is per tab.** Another tab, or a window opened later, starts its own session, with its own Turnstile check. Closing the tab erases it. A browser that duplicates a tab may copy it, and a window the page opens with `window.open()` without `noopener` gets a copy (Chromium does; a link with `target="_blank"` does not): the two then share one session, and a send in each at once gives `rate_limited` in one of them. When the storage is unavailable or refuses a write, the client keeps the session in memory for the page's life, and a page load starts over.
- **Scopes.** A conversation keeps one scope; sending in another scope starts a new conversation, and `client.conversation` (id and scope) says which one the next message continues. `newConversation()` forgets the id; `forget()` also forgets the session, in memory and in storage, for a control such as "clear this conversation".
- **When to call `health()` again.** Call it at load. If the service is unavailable then, the example stays hidden. Once the chat is visible, the unavailable notice and `rate_limited` notices without `limit` expire without a health check. If a notice is still visible after its deadline, check again only on a visitor action (focus, send or topic button). For a budget exhausted at load or on a recheck, use `retryAt`, the first 00:00 UTC after the request. If that time has already passed when the response arrives, the next action checks again. The client itself calls `health()` only when it needs a session and has no Turnstile site key yet.
- **Answers in buffered mode.** In a `private` project's scope, or once the assistant read a private file, the answer is checked before delivery: no text streams, `onProgress` reports `verifying`, and one `onText` call arrives, final. A check that rejects the answer completes the turn with a refusal text (`validation: "refused"`). A check that fails or cannot reach the judge fails the turn with `service_unavailable` (a `stream` error, in the table of section 3.3): nothing is delivered.

## 6. Content Security Policy and origins

Only if the site sets a policy: look for `<meta http-equiv="Content-Security-Policy">` in the layouts and for headers in the host's configuration (`_headers`, `netlify.toml`, `vercel.json`, `next.config.*`). A site with no policy needs none for the client; do not add one unasked. Merge these entries into the existing directives, keeping what is there:

```text
script-src 'self' https://challenges.cloudflare.com;
frame-src https://challenges.cloudflare.com;
connect-src 'self' http://localhost:8787;
```

- `script-src`: the site serves the client and your script; the client loads Cloudflare's Turnstile script when a session is first needed. `frame-src`: Turnstile's challenge is an iframe. `connect-src`: `<service-url>`, which changes for production.
- A policy with only `default-src` needs care: adding `script-src` stops the fallback for scripts, so copy the sources of `default-src` into each new directive.
- The client adds no style, image or font, so `style-src`, `img-src` and `font-src` need nothing for it; your stylesheet is a file of the site.

Origins and Turnstile hostnames are as for the widget: sections 4.2 and 4.3 of the integration guide. Locally, `<origin>` is in `ASKFOLIO_ALLOWED_ORIGINS` and the test keys work on any hostname; in production, both lists must cover the site's hosts.

## 7. The checks

Run them on `<origin>`, against the local service, with the test keys. All but the two commands need a browser. If you have none, run the commands, ask the human to do the rest, and report which checks you did not see yourself.

```sh
curl -s http://localhost:8787/v1/health
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Origin: <origin>' -H 'Content-Type: application/json' -d '{"turnstileToken":"XXXX.DUMMY.TOKEN.XXXX"}' http://localhost:8787/v1/sessions
```

The second must print `201`: it opens a session the way the client does, with the dummy token of the test keys, and calls no model.

To see a working page first, the repository's reference example runs against the same service. From `<checkout>`, after a build of the checkout (section 2, "From a build"; the example serves the built files, not downloaded ones): `node examples/portfolio-demo/serve.mjs`, then open `http://localhost:5173/headless/` (`http://localhost:5173` must be in `ASKFOLIO_ALLOWED_ORIGINS`). Its project button names a demo id: change `data-askfolio-scope` in the browser's inspector to a real one to ask about a project.

In the browser, keep the developer tools open on the console and the network panel. Then:

1. **The page shows the chat.** After load: the section is visible with the disclosure "AI assistant. Answers may contain mistakes." on top, the topic buttons are visible, the network panel shows `GET /v1/health`, and the console shows no error from the chat's files or requests and no Content Security Policy violation (the site's own errors, a missing `favicon.ico` for instance, are not the chat's).
2. **A session opens.** Click into the question field. The Turnstile test challenge appears and passes by itself, the network panel shows `POST /v1/sessions` answering `201`, and the console's `sessionStorage` (Application or Storage panel) holds the key `askfolio:session:http://localhost:8787`.
3. **One question in each scope gets an answer.** With the `profile` button, then `all`, then a project button whose id the snapshot holds (section 3.4), send its draft or a short question. The answer streams into its bubble (a `private` project shows the checking label and arrives at once), the status line clears, a Sources list follows, and the screen reader region (`#askfolio-live`) ends with the answer's text. Each later change of topic writes a divider. A network list may show `POST /v1/chat` as aborted after the answer is complete: the client closes the stream after its last event, so that is not a failure. These are paid model calls on the owner's key: one question per scope, and prefer `public` projects, which need no judge call.
4. **The conversation survives a page load.** Reload the page. The last conversation's messages are drawn again, and the network panel shows no new `POST /v1/sessions`.
5. **A job offer gets a report.** Paste an offer of at least 200 characters and press Analyse: a real job description, or a generic one you write for the check (a role, its tasks, the skills it asks for, a few paragraphs), will do. The status line shows "Reading the job offer…" and the later steps, then the report appears with the disclaimer first (if your site lets the visitor close the disclaimer and you closed it in an earlier run, clear that choice first: section 4.5). Before that, check the inline errors, which cost nothing: a text under 200 characters shows "This text is too short to be a job offer." on Analyse, and a file that is not a PDF shows "Only PDF files are accepted." when picked. The analysis is one paid call, or a few.
6. **Without the service, the site works.** Stop the service with `docker compose -f <checkout>/deploy/docker-compose.yml stop askfolio` and reload: the chat and the topic buttons are hidden, and the rest of the page works. Reload once more with the service running, stop it again, then send a question: "The assistant cannot be reached…" appears and the question is back in the field. Then `docker compose -f <checkout>/deploy/docker-compose.yml start askfolio`. If the stack is not yours to stop, change `SERVICE_URL` to `http://localhost:1` in your script instead, and change it back.

The degraded states. Each needs a change in `<checkout>/.env` and `docker compose -f <checkout>/deploy/docker-compose.yml up -d askfolio` (`restart` does not read the file again), then the original value back and `up -d askfolio` again. Read the line first with `grep`, so that you can restore it exactly. A restart empties the local service's memory state: sessions, conversations and counters start over. A tab already open keeps its stored session, which the client trusts until the service refuses it at a send, so focusing the field there asks for no session: a check that needs a new session uses a new tab, opened after the restart. Until the human gives the contact address (section 8), the notices appear without the contact link; that is expected.

| State | How | What the page shows | Cost |
|---|---|---|---|
| Budget exhausted | `ASKFOLIO_DAILY_BUDGET_USD=0`, then reload | The budget notice (with the contact link once there is one), Send and Analyse disabled | None |
| Visitor's limit | `ASKFOLIO_VISITOR_DAILY_BUDGET_USD=0.01`, then a new tab, and send questions. Each answer adds its cost to the visitor's share: the gauge appears from 50 %, the notice at 100. Ask again until the notice appears: how many questions it takes depends on their price, an ordinary short answer adding from a few percent to a few tens, so a share below 50 after one question, and no gauge, is expected | From 50 %, the gauge and its sentence; at 100, the last answer, then the limit notice with the local hour of 00:00 UTC (with the contact link once there is one), the gauge full, Send and Analyse disabled | Paid calls: about 0.01 USD in all, plus the last answer |
| Rate limited | `ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR=1`. Open the page in a new tab and click into the field: a session opens, the hour's one. Then open the page in a second new tab, which has its own `sessionStorage`, and click into the field. Run no `curl` session check in between: it counts too | In the second tab, the limit notice (with the contact link once there is one), no Turnstile challenge under it, Send disabled until the end of the hour | None |
| Conversation expired | After check 4, restart the service (`docker compose -f <checkout>/deploy/docker-compose.yml restart askfolio`: the development session secret changes), then send a question | A second Turnstile check, the note "Your previous conversation expired…", then the answer | One paid call |
| Human check failed | The always-fail keys `2x00000000000000000000AB` and `2x0000000000000000000000000000000AA`, then a new tab, and click into the field | "The human check failed. Please try again." | None |

### When a check fails

| What you see | Likely cause | Fix |
|---|---|---|
| Nothing of the chat, no request in the network panel | The script did not load or failed: wrong path, sub-path, `script-src`, or an error in the console | Sections 3.1 and 6 |
| Nothing of the chat, `GET /v1/health` failed or blocked | The service is down, the wrong `SERVICE_URL`, or `connect-src` | Sections 1 and 6 |
| Nothing of the chat while the service answers `curl` on its own machine; the browser runs on another machine, with only the site's port forwarded | The page calls `<service-url>` from the browser's machine, where nothing answers on the service's port | Forward the service's port too (`8787` locally), as the site's is, then reload |
| Nothing of the chat, health answers `snapshot: null` | The service runs without content | Section 1.2 of the integration guide |
| "The assistant cannot be reached…" at the first focus or send, while health works; a CORS error in the console | `<origin>` is not allowed: the preflight's `403` reaches the page as a network failure | Section 1.3 of the integration guide |
| "The human check failed", no challenge visible | `script-src` or `frame-src` blocks Turnstile, the container is hidden, or the site key and the secret do not match | Sections 6 and 3.3; section 1.2 of the integration guide |
| The unavailable notice once a session is needed | The service cannot reach Cloudflare to verify the token | Check the machine's network |
| "This topic is not available." | A project id the snapshot does not hold | Section 3.4 |
| The limit notice at once | Too many sessions from one address: 20 an hour by default (`ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR`); each new tab and each `curl` check counts | Wait, or raise it in `.env` |
| The budget notice | The local daily budget is spent (`ASKFOLIO_DAILY_BUDGET_USD`) | It resets at 00:00 UTC, or at a restart with memory state |
| "You have reached your limit for today" | Your address spent its daily ceiling (`ASKFOLIO_VISITOR_DAILY_BUDGET_USD`, set below the daily budget in `.env`; `deploy/.env.example` sets the two equal); every local check comes from one address | It resets at 00:00 UTC, or at a restart with memory state; or set it back to the daily budget's value in `.env` |
| Answers appear as raw Markdown (`**`, `#`) | The answer is drawn with `textContent` instead of `renderMarkdown` | Section 4.2 |
| Old messages after a reload belong to another conversation | The page's log is not tied to `client.conversation.id` | Section 3.3 |

## 8. Stop points

At each of these, stop and ask the human; continue only with their answer. If you have nothing else to do on the branch, end with the question.

- **Stop point: the production Turnstile widget and its hostnames,** and **stop point: the production service URL.** As in section 6 of the integration guide. Local work does not wait for them.
- **Stop point: content that is not the site owner's.** When `owner.name` in the snapshot's manifest does not evidently name the person the site belongs to (section 1), ask before any question to the assistant: its answers would speak for someone else. The human decides whether this owner's content goes into the local service (the owner path, section 1.2 of the integration guide), or whether you have the wrong site or service.
- **Stop point: the contact address shown to visitors.** Ask which address or page the contact link must hold. It is published in the page source and shown to every visitor, so it is the owner's choice; an address found in a repository is not that choice until they confirm it. Until they answer, leave the link out: the notices then appear without it.
- **Stop point: the wording of the privacy page,** including the storage of section 4.5. Show the draft and ask the human to approve it. A draft may stay on the branch, marked as such.
- **Stop point: consent for the storage.** Whether the client's `sessionStorage`, the page's copy of the messages if it keeps one, and a closed notice the page remembers need a consent banner is the owner's conclusion as controller (section 4.5). Ask; until they answer, keep the example's storage and add no banner, and say so in your report. If they decline the storage, use `storage: "memory"`, drop the page's log, and remember no closed notice.
- **Stop point: going live.** Any push of the site's repository is going live. Never push on your own. Ask with the branch, its diff and the open stop points in hand. An approval covers that one push.

Also ask, as they come up: a key the service needs (the human writes it in `<checkout>/.env`); the owner path's own stop points; a project of the site that does not clearly match an id (section 3.4); a site policy that would have to be weakened (section 6).

At the end of the local work, report: the branch, nothing pushed; the pinned version and commit; each check and its result, with those you did not see yourself; `<origin>` and what you changed in `<checkout>/.env` (and that you restored it); the stop points answered, and those still open.

## 9. Production, later

Section 7 of the integration guide applies, with these differences for the site: the service URL is `SERVICE_URL` in your script, not an attribute, and the contact link and the privacy link are in your markup. The real Turnstile challenge runs only on the site's real origin, so the browser check there (the chat shows, a session opens, one question) is the human's, after they publish.

## 10. API reference

The declarations as they ship, with their comments; `askfolio-client.d.ts` and `askfolio-markdown.d.ts` in the build are these, byte for byte (a test compares them). The comments cite Askfolio's documents (`docs/03` and so on) for those who have them; everything you need is in the comments themselves and in the sections above.

### 10.1 `askfolio-client.d.ts`

```ts
/**
 * What the assistant answers about: the owner's profile, everything, or one project
 * (`project:<id>`, id matching /^[a-z0-9][a-z0-9-]{0,63}$/). A conversation keeps one scope:
 * sending in another scope starts a new conversation.
 */
export type Scope = "profile" | "all" | `project:${string}`;
/**
 * What every operation resolves to. The client never throws and none of its promises
 * rejects, so a failure cannot break the page (rule 1 of the Askfolio repository's `AGENTS.md`:
 * the portfolio never depends on the service). Branch on `ok`, then on `error.kind`.
 */
export type Result<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    error: AskfolioError;
};
/** The service's error codes (docs/03 §2). Map them to your own text; never show the service's `message`. */
export type ErrorCode = "invalid_request" | "invalid_scope" | "turnstile_failed" | "origin_not_allowed" | "unauthorized" | "not_found" | "conversation_limit" | "payload_too_large" | "unsupported_media_type" | "document_unreadable" | "rate_limited" | "budget_exhausted" | "service_unavailable" | "internal_error";
/**
 * Why a client-side check refused an input. Nothing was sent.
 *
 * - `invalid_scope`: the scope does not match the grammar; `limit` is null.
 * - `message_empty`: nothing left after normalisation; `limit` is null.
 * - `message_too_long`: `limit` is `limits.maxMessageChars`.
 * - `offer_text_too_short`: `limit` is `limits.jobOfferMinTextChars` (an empty text too).
 * - `offer_text_too_long`: `limit` is `limits.jobOfferMaxTextChars`.
 * - `offer_pdf_type`: not declared as a PDF, or no `%PDF-` in its first 1024 bytes; `limit` is null.
 * - `offer_pdf_too_large`: `limit` is `limits.jobOfferMaxPdfBytes`.
 */
export type InputCode = "invalid_scope" | "message_empty" | "message_too_long" | "offer_text_too_short" | "offer_text_too_long" | "offer_pdf_type" | "offer_pdf_too_large";
/** A refused input: the code, and the limit it broke when there is one. */
export type InputError = {
    kind: "input";
    code: InputCode;
    limit: number | null;
};
/**
 * Why an operation failed. Each kind tells the page what it can do:
 *
 * - `http`: the service refused the request before any answer streamed. `retryAfter`, in
 *   seconds, comes from `Retry-After` and is set on `rate_limited` and `budget_exhausted`.
 *   `rate_limited` merges several causes (the service busy: concurrency, or turns in flight
 *   holding the rest of the day's budget; session quota; IP quota) that the contract does not
 *   tell apart; only `retryAfter` differs. The visitor's daily spend ceiling is the exception:
 *   its refusal carries `limit: "visitor_daily_budget"`. `unauthorized` and `not_found` reach the
 *   page only when the one automatic resend did not fix them. `origin_not_allowed` reaches
 *   the page only outside a browser: in a browser it is a `network` failure, see below.
 * - `stream`: the stream had opened, then the service sent an `error` event (`code` is
 *   `service_unavailable` when the turn passed its deadline, the model provider failed, or the
 *   judge could not check an answer about a private project, else `internal_error`). The turn
 *   was not saved: the conversation does not contain it. Text that `onText` gave before the
 *   error (`final: false`: a public prefix before the turn read a private file, or deltas
 *   before the provider failed) may stay on screen, but it is not a saved answer; the rest was
 *   withheld. The visitor may send the message again.
 * - `network`: no HTTP answer the page may read: offline, DNS, the service unreachable, a
 *   Content Security Policy blocking `connect-src`, or a CORS refusal. A site origin missing
 *   from the service's ASKFOLIO_ALLOWED_ORIGINS shows up here, because the service refuses
 *   the preflight without CORS headers and the browser hides its answer. Health uses no
 *   preflight: if `health()` says available but `connect()` fails with `network`, check the
 *   allowed origins first.
 * - `dropped`: the stream ended before its last event: silent for 45 seconds (keepalives
 *   included), closed early, or carrying an event the client cannot read (for example a
 *   job-offer report without `disclaimer`, which the client refuses: rule 13 of the Askfolio
 *   repository's `AGENTS.md`, which keeps the AI disclosure and the report's disclaimer). Its
 *   quota is spent. A chat turn dropped before its final text arrived (no `onText` call with
 *   `final: true`) was not saved. One dropped after the final text may have been saved: the
 *   service saves the turn once the final text is sent, just before the stream's last event,
 *   so the conversation may already contain the exchange, and the page should keep the final
 *   text it showed. Never resend automatically; let the visitor decide.
 * - `turnstile`: no session, because of Turnstile: the script did not load (`script`: network
 *   or CSP), the challenge failed or expired (`challenge`), no container was available
 *   (`container`), or the service refused the token (`rejected`, a `403 turnstile_failed`).
 *   The next `connect()` (or send) resets the challenge and tries again.
 * - `unavailable`: a session was needed, and health says the service cannot serve. Nothing
 *   else was sent. Hide or disable the chat (rule 1 of the Askfolio repository's `AGENTS.md`:
 *   the portfolio never depends on the service).
 * - `input`: a client-side check refused the input; nothing was sent.
 * - `busy`: another turn (message or job offer) is in flight on this client; nothing was sent.
 * - `aborted`: `stop()` or `destroy()` ended the operation.
 */
export type AskfolioError = {
    kind: "http";
    code: ErrorCode;
    status: number;
    retryAfter: number | null;
    /**
     * Set only on the `rate_limited` of the visitor's daily spend ceiling: `retryAfter` then runs
     * to 00:00 UTC, and `usage.visitorShare` is 100, unless the request was sent before a
     * 00:00 UTC and the refusal read after it (see `Usage`): wait `retryAfter` all the same.
     * Show your limit message, not a quota's.
     */
    limit?: "visitor_daily_budget";
} | {
    kind: "stream";
    code: ErrorCode;
} | {
    kind: "network";
} | {
    kind: "dropped";
    reason: "stalled" | "closed" | "invalid_event";
} | {
    kind: "turnstile";
    reason: "script" | "challenge" | "container" | "rejected";
} | {
    kind: "unavailable";
    status: "unavailable" | "budget_exhausted";
} | InputError | {
    kind: "busy";
} | {
    kind: "aborted";
};
/** What the page should do with its chat interface: show it, or hide or disable it. */
export type ServiceStatus = "available" | "unavailable" | "budget_exhausted";
/** The service's daily budget in three states (docs/03 §2.2); never an amount. */
export type BudgetLevel = "ok" | "near_limit" | "exhausted";
/**
 * Where the visitor and the service stand against the day's limits (`client.usage`), as the
 * service last said. Both count from 00:00 UTC; after that hour both are null until the service
 * says again. What a response says is of the UTC day its request was sent: a response to a
 * request sent before a 00:00 UTC and read at or after it changes neither field, since the
 * client cannot tell which day the service counted. Never an amount.
 */
export interface Usage {
    /**
     * The visitor's spend of the day over their daily ceiling, a whole percentage from 0 to 100;
     * null before the service said it. At 100 the visitor's next request is refused until
     * `resetAt`. It is their own share, not what remains: the service's budget can close the day
     * whatever it says. Show nothing below 50.
     */
    visitorShare: number | null;
    /**
     * The service's daily budget: `near_limit` from 75 % of it (the assistant may pause until
     * `resetAt`), `exhausted` once the day is closed. Null when not known.
     */
    budget: BudgetLevel | null;
    /** The next 00:00 UTC, in ms since epoch: when both start again. Format it in local time. */
    resetAt: number;
}
/** The result of `health()`. It never fails: every failure is `unavailable`. */
export interface Health {
    status: ServiceStatus;
    /**
     * The service's budget in three states; null with `unavailable`, whatever its reason. `status`
     * already says `budget_exhausted` when it is closed. It is what this answer said, even one
     * that arrived after the 00:00 UTC that followed its request, which may speak of the day
     * before: `usage.budget` keeps no such value, so draw from `usage`.
     */
    budget: BudgetLevel | null;
    /**
     * With `budget_exhausted`: when to check again, in ms since epoch: the first 00:00 UTC after the
     * request was sent. Already past when the answer arrived after that hour: check again at the
     * visitor's next action. Otherwise null.
     */
    retryAt: number | null;
    /**
     * With `unavailable`: why, for your logs only; do not branch the interface on it.
     * `invalid_service_url` means the `serviceUrl` option was refused. Otherwise null.
     */
    reason: "network" | "timeout" | "http_status" | "bad_response" | "no_snapshot" | "invalid_service_url" | null;
    /** When the answer arrived, in ms since epoch. */
    checkedAt: number;
}
/** The limits of a session (docs/03 §4.1). Before any session, the service's default values. */
export interface Limits {
    messagesPerSession: number;
    jobOffersPerSession: number;
    maxMessageChars: number;
    maxTurnsPerConversation: number;
    jobOfferMaxPdfBytes: number;
    jobOfferMaxPdfPages: number;
    jobOfferMaxTextChars: number;
    jobOfferMinTextChars: number;
}
/** The current session. The token itself is never exposed. */
export interface SessionInfo {
    /** ISO 8601 UTC. The session ends then, whatever happens; the next send creates a new one. */
    expiresAt: string;
    limits: Limits;
}
/** The conversation the next message continues. */
export interface Conversation {
    id: string;
    scope: Scope;
}
/**
 * The subset of the Web Storage API the client uses, to inject a store of your own (tests,
 * Node). The client writes one key, `askfolio:session:<serviceUrl>`, holding the session
 * token, its expiry, the limits, the conversation id and its scope, as JSON.
 */
export interface SessionStore {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}
/**
 * Where Turnstile runs. Either give a container, and the client loads Cloudflare's script
 * when a session is needed (never at load), renders the challenge in a child element it adds
 * to the container, and removes that child once the session exists; or give `getToken`, if
 * you render Turnstile yourself (action `TURNSTILE_ACTION`) or run without a browser.
 */
export type TurnstileOptions = {
    /**
     * The element the challenge goes in, or a function returning it when needed (for an
     * interface rendered later). Keep it in the layout whenever the chat can send: a
     * session may be renewed during a send, and an interactive challenge must be visible.
     * It is empty except while a challenge is shown, so `:empty { display: none }` works.
     */
    container: HTMLElement | (() => HTMLElement | null);
    /** Default "auto". */
    theme?: "auto" | "light" | "dark";
    /** Default "normal". "flexible" fills the container's width. */
    size?: "normal" | "flexible" | "compact";
    /** Default "always". "interaction-only" shows the challenge only when the visitor must act. */
    appearance?: "always" | "interaction-only";
} | {
    /**
     * Returns a fresh Turnstile token for `siteKey`, or null on failure. Called once per
     * session attempt; a token is single-use. Cloudflare's test keys give the dummy token
     * `XXXX.DUMMY.TOKEN.XXXX`, accepted only by a service running with the test secret.
     */
    getToken: (siteKey: string, signal: AbortSignal) => Promise<string | null>;
};
/** Options of `new AskfolioClient()`. */
export interface AskfolioClientOptions {
    /** The service's base URL, for example "https://askfolio-jane.fly.dev". http(s), no query or fragment. */
    serviceUrl: string;
    turnstile: TurnstileOptions;
    /**
     * Where the session is kept between page loads. "session" (default) uses `sessionStorage`:
     * a page load in the same tab keeps the session and the conversation, until the tab closes
     * or the session expires; it falls back to memory when the storage is unavailable or refuses
     * a write. "memory" keeps nothing across page loads. Never `localStorage`, never a cookie.
     */
    storage?: "session" | "memory" | SessionStore;
    /**
     * The `fetch` to use; defaults to the global one, looked up when a request is made. Outside a
     * browser, wrap it to add an `Origin` header the service allows: browsers send it, Node does not.
     */
    fetch?: typeof fetch;
}
/** A step of the work in progress (docs/03 §8.2). Show it as a transient status line. */
export interface Progress {
    stage: "exploring" | "writing" | "verifying";
    /** With "exploring": the tool called. Absent while a job offer's requirements are being read. */
    tool?: "list_files" | "search_files" | "read_file";
    /** With a tool: the virtual path it was called on. A name, never content. */
    path?: string;
}
/** A file the answer was built from. Names only, never content, for every tier. */
export interface SourceFile {
    path: string;
    kind: "profile" | "index" | "card" | "file";
    /** Present for "card" and "file". */
    projectId?: string;
    /** Present for "card" and "file". */
    tier?: "public" | "private" | "summary-only";
}
/** A chat message to send, and what to call while the answer arrives. */
export interface MessageRequest {
    scope: Scope;
    /** Normalised and checked against `limits.maxMessageChars` before anything is sent. */
    message: string;
    /**
     * The whole text to show so far: replace what you show with it, never append. Called as the
     * answer streams, and once more with `final: true` and the authoritative text, which may
     * differ from what streamed (a turn that switched to checked mode mid-way streams only a
     * prefix). A checked answer arrives in one call. It is Markdown: render it with
     * `renderMarkdown` from askfolio-markdown.js, or as text; never with `innerHTML`.
     */
    onText?: (text: string, final: boolean) => void;
    /** Work in progress. During streaming it is transient: the next `onText` means text resumed. */
    onProgress?: (progress: Progress) => void;
    /**
     * The conversation this message continued is gone (session expired or purged): the message
     * is being resent once, in a new conversation, and the assistant no longer has the earlier
     * context. Called before the new answer starts; tell the visitor.
     */
    onConversationExpired?: () => void;
}
/** A completed answer. */
export interface Answer {
    /** The authoritative final Markdown, the same text as the last `onText` call. */
    text: string;
    /** "buffered": the answer was checked before delivery, or the turn switched to checked mode. */
    mode: "streamed" | "buffered";
    /** "refused": `text` is the fixed refusal. "rewritten": the answer was rewritten after a check. */
    validation: "not_required" | "passed" | "rewritten" | "refused";
    sources: SourceFile[];
    turnId: string;
    /**
     * The conversation the turn was saved in; `client.conversation` now points to it, unless
     * `newConversation()` or `forget()` was called during the turn. Null if not saved.
     */
    conversationId: string | null;
}
/**
 * A job offer: pasted text, or a PDF. The PDF goes to the service only, as the form field
 * `file` with the fixed file name `offer.pdf`: the visitor's own file name never leaves the
 * browser. Nothing is stored.
 */
export type OfferInput = {
    text: string;
} | {
    pdf: Blob;
};
/** A job offer to send, and what to call while it is analysed. */
export type OfferRequest = OfferInput & {
    onProgress?: (progress: Progress) => void;
};
/** A job-offer report (docs/09 §5). Render it as structured text, never as HTML. */
export interface JobOfferReport {
    formatVersion: 1;
    /** ISO 639-1 code of the offer's language. */
    language: string;
    summary: string;
    requirements: Requirement[];
    gaps: string[];
    questionsForCandidate: string[];
    /**
     * The fixed notice that the analysis is AI-generated. Always present. Show it first, unless
     * the visitor closed it after seeing it (docs/14 §4.5).
     */
    disclaimer: string;
    input: {
        kind: "text" | "pdf";
        characters: number;
        pages?: number;
        truncated: boolean;
    };
}
export interface Requirement {
    requirement: string;
    importance: "must" | "nice";
    match: "strong" | "partial" | "none" | "unknown";
    evidence: Evidence[];
}
export interface Evidence {
    /** "profile", or a project id. */
    projectId: string;
    description: string;
    /** Virtual paths, public projects only. */
    files?: string[];
}
/** What a job offer gives: a report, or a refusal to show as text. */
export type OfferOutcome = {
    kind: "report";
    report: JobOfferReport;
    sources: SourceFile[];
    turnId: string;
} | {
    kind: "refused";
    text: string;
    sources: SourceFile[];
    turnId: string;
};
/**
 * A client of one Askfolio service, with no interface: the page owns every visual and every
 * interface state. Create one per page. Loading this module and constructing the client make
 * no request and read no storage.
 */
export declare class AskfolioClient {
    #private;
    /** Never throws. An invalid `serviceUrl` is logged once; `health()` then says `unavailable`. */
    constructor(options: AskfolioClientOptions);
    /**
     * Calls the service's health endpoint (5 s timeout) and says whether to show the chat.
     * Call it when the page loads and when the visitor opens the chat. The client never calls it
     * on its own, except when it creates a session (in `connect()`, or in a send or a job offer that
     * needs one) and has not seen the Turnstile site key yet.
     */
    health(): Promise<Health>;
    /**
     * Makes sure a session exists. Resolves at once with a session restored from storage or
     * created earlier; otherwise runs Turnstile and creates one (calling health first if needed).
     * Optional: a send connects by itself. Call it when the visitor opens the chat or focuses
     * the input, so that the challenge runs while they type. Concurrent calls share one attempt.
     * A restored session is trusted until the service refuses it; the next send then renews it.
     */
    connect(): Promise<Result<SessionInfo>>;
    /**
     * Sends a message and delivers its answer. One turn at a time per client: a send during
     * another turn resolves to `busy` without a request. Continues `conversation` when its scope
     * equals `request.scope`, otherwise starts a new conversation. On a refused session (`401`)
     * the client creates a new one and resends once in a new conversation; on a conversation
     * the service no longer knows (`404`) it resends once in a new conversation; when the message
     * continued a conversation, both call `onConversationExpired`. A request the service admits
     * spends one message of the session's and the visitor's quotas, whatever happens next (a
     * dropped or stopped turn included); a request it refuses before admission (`401`, `404`,
     * `409`, `429`, `503`) spends none. The client cannot tell how much quota is left: do not
     * count it down from the number of sends.
     */
    sendMessage(request: MessageRequest): Promise<Result<Answer>>;
    /**
     * Checks a job offer as `sendOffer` will, without sending it: for an inline error as soon as
     * the visitor picks a file or types. Uses the session's limits, or the defaults before a session.
     */
    checkOffer(input: OfferInput): Promise<InputError | null>;
    /**
     * Checks, then sends a job offer, and delivers its report. Same rules as `sendMessage`: one
     * turn at a time, one resend after a `401`. The service answers `document_unreadable` for a
     * PDF it cannot read (scanned, encrypted, too many pages), as an `http` error.
     */
    sendOffer(request: OfferRequest): Promise<Result<OfferOutcome>>;
    /**
     * Stops the turn in flight, which resolves to `aborted`; does nothing without one. Its
     * quota is spent. A turn stopped before its final text arrived is not saved: the
     * conversation does not contain it. One stopped after the final text (`onText` with
     * `final: true`) may already be saved. The service frees the session's stream slot only
     * when it sees the connection close, so a send right after a stop may get `rate_limited`
     * with a short `retryAfter` (5 s): wait that long, then let the visitor resend. A session
     * being created for the turn is not cancelled; it is kept for the next send.
     */
    stop(): void;
    /** Forgets the conversation id: the next message starts a new conversation in its scope. */
    newConversation(): void;
    /**
     * Forgets the session and the conversation, in memory and in storage, and stops the turn in
     * flight. The next send needs a new session (a new Turnstile check).
     */
    forget(): void;
    /**
     * Stops everything, removes the Turnstile challenge and makes the client inert. Afterwards
     * `connect()`, `sendMessage()` and `sendOffer()` resolve to `aborted` without a request;
     * `health()` makes no request and resolves to `unavailable`; `checkOffer()` still checks,
     * since it sends nothing; the getters keep their last values. Storage is kept, so a new
     * client on the next page restores the session. For an interface that unmounts; a full page
     * load needs no call.
     */
    destroy(): void;
    /** Whether a turn (message or job offer) is in flight. */
    get busy(): boolean;
    /** The session, restored or created; null before one exists or after it was refused. */
    get session(): SessionInfo | null;
    /** The session's limits, or the service's defaults before a session. For counters and inline checks. */
    get limits(): Limits;
    /**
     * The visitor's share of their daily ceiling and the service's budget, as the last
     * health, session, answer or refusal said them (docs/14). Read it after each of those.
     */
    get usage(): Usage;
    /** The conversation the next message in the same scope continues; null before the first saved turn. */
    get conversation(): Conversation | null;
}
/** Length of a message as the service counts it (code points after normalisation), for a counter. */
export declare function messageLength(text: string): number;
/** Length of a pasted job offer as the service counts it, for a counter. */
export declare function offerTextLength(text: string): number;
/**
 * The official AI disclosure (docs/06 §10, item 1). Show it permanently wherever the chat is
 * visible, in the page's language: this is your duty (rule 13 of the Askfolio repository's
 * `AGENTS.md`: the AI disclosure is never hidden; D13). You may say more next to it.
 */
export declare const AI_DISCLOSURE: Readonly<{
    readonly en: "AI assistant. Answers may contain mistakes.";
    readonly fr: "Assistant IA. Les réponses peuvent contenir des erreurs.";
}>;
/**
 * The fixed job-offer disclaimer (docs/09 §6), in the past tense: every report carries it in
 * `report.disclaimer`, in French for an offer in French, in English otherwise. Next to the
 * job-offer form, show `OFFER_NOTICE`.
 */
export declare const OFFER_DISCLAIMER: Readonly<{
    readonly en: string;
    readonly fr: string;
}>;
/**
 * The job-offer notice before any analysis (docs/09 §6, docs/06 §10, item 2), in the future
 * tense: show it next to the job-offer form, in the page's language. A text of your own may
 * replace it if it says the same four things: the analysis is AI-generated, gives no score or
 * ranking of the candidate, may be wrong, and must be reviewed by a human. The visitor may close
 * it once seen (docs/14 §4.5).
 */
export declare const OFFER_NOTICE: Readonly<{
    readonly en: string;
    readonly fr: string;
}>;
/** The Turnstile action the service expects, for `getToken` implementations: "askfolio_session". */
export declare const TURNSTILE_ACTION: "askfolio_session";
```

### 10.2 `askfolio-markdown.d.ts`

```ts
/** Options of `renderMarkdown`. */
export interface RenderMarkdownOptions {
    /** The document that creates the nodes. Defaults to the global `document`; required outside a browser. */
    document?: Document;
}
/**
 * Renders an answer's Markdown into a fragment of allowlisted elements and text nodes, the
 * widget's renderer (docs/08 §9): no raw HTML, no images, no attributes but `href` on http(s)
 * links (opened in a new tab, `rel="noopener noreferrer nofollow"`) and `start` on ordered
 * lists; `h1` and `h2` become `h3`. An answer past the parser's bounds, or one it fails on, is
 * rendered as plain paragraphs. Insert the fragment with `replaceChildren` or `append`; a
 * framework needs a ref. Never throws, except with no `document` to build nodes with.
 * While text streams, re-render at most once per animation frame.
 */
export declare function renderMarkdown(markdown: string, options?: RenderMarkdownOptions): DocumentFragment;
```
