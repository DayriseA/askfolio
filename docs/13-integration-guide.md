# 13 — Integration guide

This guide is for an agent, or a person, who embeds the Askfolio widget in a portfolio site. The reader works in the portfolio's own repository, with a clone of the Askfolio repository next to it, typically after a request such as "integrate the Askfolio widget into this portfolio". It gives the whole path in order: a running service, the widget file, the embedding, the site's side of security, the checks, and the points where you stop and ask the human. `askfolio guide integration` prints this file.

**Which option.** The widget is a finished chat panel that needs no code. If the human wants the site's own chat interface instead, built by the site, follow the headless client's guide, `docs/14-headless-client.md` (`askfolio guide headless`): it points back here for what both options share.

Getting the owner's content into a service, and deploying it, is the job of the operator guide (`docs/12-operator-guide.md`, printed by `askfolio guide`). This guide sends you there for that only. Every value the integration itself needs is here.

Placeholders:

- `<site>`: the portfolio's repository. `<checkout>`: the clone of the Askfolio repository. `<workspace>`: the owner workspace (`docs/12-operator-guide.md` section 2.1).
- `<origin>`: the site's local origin, `scheme://host:port`, exactly as the browser's address bar shows it, for example `http://localhost:4000`.
- `<service-url>`: the service's origin. Locally it is `http://localhost:8787`.
- `<id>`: a project id.
- `askfolio`: the CLI, `node <checkout>/packages/cli/dist/bin.js`, after a build of the checkout (section 2, "A build").
- Addresses under `example.com` and the project id `billing-engine` are examples. Never publish them, and never invent a real value: the stop points of section 6 say who gives it.

Commands are for a POSIX shell. On Windows, use Git Bash or PowerShell 7 (Windows PowerShell 5.1 and `cmd.exe` do not run them as written), and write `<checkout>` with forward slashes.

## The path

1. Create a new local branch in `<site>`, from the branch the human names (otherwise the default branch), and work only there.
2. Get a running service that allows the site's local origin (section 1).
3. Get the widget file from a release or a build, and copy it and its pin into the site (section 2).
4. Embed the element, the scripts, the project buttons and the job-offer button, then theme it (section 3).
5. Do the site's side of security: Content Security Policy, origins, privacy page (section 4). The contact address and the privacy wording are stop points.
6. Run the checks against the local service (section 5).
7. Report to the human: the branch, the pin, the checks with what you could not run, and the stop points still open (section 6). Production comes later (section 7).

Rules for the whole path:

- **Never push the site's repository, and never touch its default branch,** unless the human approves that one push (section 6). GitHub Pages and similar hosts publish on push, and the branch holds local values.
- **The site holds no secret.** It holds `service-url` and nothing else from the service. The Turnstile site key reaches the widget through `GET /v1/health`, and the keys stay in the service's configuration.
- **Never ask the human to paste a key into the conversation, and never print `<checkout>/.env`.** It holds secrets. Read or change only the line you need: `grep '^ASKFOLIO_ALLOWED_ORIGINS=' <checkout>/.env`.
- **The site must keep working without the service.** The site serves the widget file itself, never the service, and no content of the page depends on the widget.
- **Do not edit the widget file,** and do not hide its "AI assistant" disclosure.
- If your harness refuses a command or a write, report it and let the human decide. Do not work around it.

## 1. A running service

The widget needs a service to talk to, so this comes first. Locally it is the stack of `deploy/docker-compose.yml`, with memory state and Cloudflare's test keys. Production comes later (section 7).

### 1.1 Is one running?

```sh
curl -s http://localhost:8787/v1/health
```

The answer has `version`, `snapshot` (`null`, or `{ "version", "formatVersion" }`), `budget` (`ok`, `near_limit` or `exhausted`; a value your code does not know reads as `ok`), `state` (`ok` or `degraded`) and `turnstileSiteKey`. It holds no list of projects (section 3.3).

- `snapshot` is not `null`, and `turnstileSiteKey` is `1x00000000000000000000AA`: go to section 1.3.
- `snapshot` is `null`: the service runs without content. Do the first bullet of section 1.2, then restart it.
- Another `turnstileSiteKey`: this service does not run on the test keys, so a local page cannot open a session on it. Ask the human.
- No answer: section 1.2.

If you did not start the stack yourself, it is someone else's: ask before you stop it or change its environment.

### 1.2 Starting one

- **Content.** With no snapshot in `<checkout>/snapshot/` yet, follow the owner path of `docs/12-operator-guide.md` (`askfolio guide`), sections 1 to 6, up to `askfolio push --target local:<checkout>/snapshot --workspace <workspace>`. That path has its own stop points (the profile, each project's tier, the owner's notes and the names they hold, scan findings, the review of the cards): they stay the owner's. This integration needs no `askfolio eval` and no production step, so stop after the local push.
- **Environment.** `deploy/docker-compose.yml` reads every variable from one file, `<checkout>/.env` (`env_file`); it interpolates none. If the file is missing, create it with `cp <checkout>/deploy/.env.example <checkout>/.env`. These lines matter:

  | Variable | Value | Note |
  |---|---|---|
  | `ASKFOLIO_ENV` | `development` | The test keys and memory state are refused in production. |
  | `ASKFOLIO_ALLOWED_ORIGINS` | the list, with `<origin>` added | Section 1.3. |
  | `ASKFOLIO_TURNSTILE_SITE_KEY` | `1x00000000000000000000AA` | Cloudflare's always-pass test site key: a visible challenge that passes by itself, on any hostname. |
  | `ASKFOLIO_TURNSTILE_SECRET` | `1x0000000000000000000000000000000AA` | The matching test secret. Change both keys together: a test secret accepts only the token of a test site key, and a real secret refuses it. |
  | `ASKFOLIO_LLM_API_KEY` | the human's key | **The human writes it in the file.** Required while `ASKFOLIO_LLM_PROVIDERS` lists `openai-compatible`, the default: without it the service refuses to start; with the template's placeholder it starts, and every answer fails. |
  | `ASKFOLIO_ANTHROPIC_API_KEY` | the human's Anthropic key, or empty | Same, required only when `ASKFOLIO_LLM_PROVIDERS` lists `anthropic` (`docs/10-configuration-reference.md` section 7). |
  | `ASKFOLIO_JUDGE_API_KEY` | the human's OpenAI key | Same. Required as soon as the snapshot holds a `private` project; empty otherwise. |
  | `ASKFOLIO_STATE_URL`, `ASKFOLIO_STATE_SECRET` | empty | State stays in memory. |
  | `ASKFOLIO_SESSION_SECRET` | empty | Development only: a random value per process. |

- **Start.** `<checkout>/snapshot` must exist, even empty. The `demo` service of the compose file is not needed.

  ```sh
  docker compose -f <checkout>/deploy/docker-compose.yml up -d --build askfolio
  curl -s http://localhost:8787/v1/health
  ```

  The service exits on an invalid configuration: `docker compose -f <checkout>/deploy/docker-compose.yml logs askfolio` names each invalid variable, never its value.
- **Later changes.** After a new local push: `docker compose -f <checkout>/deploy/docker-compose.yml restart askfolio`. After a change of `.env`: `docker compose -f <checkout>/deploy/docker-compose.yml up -d askfolio`, because `restart` does not read the file again.

### 1.3 The site's origin

Start the site's local server (section 3.1 gives the usual commands) and read `<origin>` from the address bar. Then ask the service whether it allows that origin:

```sh
curl -s -o /dev/null -w '%{http_code}\n' -X OPTIONS -H 'Origin: <origin>' -H 'Access-Control-Request-Method: POST' http://localhost:8787/v1/sessions
```

`204` means allowed, `403` not allowed. Health cannot tell you: it is public and answers every origin.

On `403`, add `<origin>` to `ASKFOLIO_ALLOWED_ORIGINS` in `<checkout>/.env`, keeping the entries already there, then run `up -d askfolio` as above. If you did not start the stack, ask first (section 1.1). The variable is a comma-separated list of exact origins, without spaces, without a path and without a trailing slash, for example `http://localhost:4000,http://127.0.0.1:4000`. `http://localhost:4000` and `http://127.0.0.1:4000` are two different origins, and so are two ports. A malformed entry makes the service refuse to start.

## 2. The widget file

The file comes from one of two places:

- **A release.** From `v0.2.0` on, every version that went to production has a GitHub release, `v<version>`, with the built files attached (D14). Use it when the version you need has one.
- **A build** of the checkout, for a commit without a release: a checkout ahead of the last release (its version has no release yet), or any version before 0.2.0 (`v0.1.0` has no files).

The version you need is the one of the service the site will talk to. Locally, that service is built from the checkout: if `git -C <checkout> describe --tags --exact-match` prints `v<version>` and that release exists, use the release; otherwise build. If the human names a released version, typically the one their production service reports in health, use its release. When unsure, build: it always works.

### A release

`<repo>` is the GitHub address of the Askfolio repository, `https://github.com/<owner>/<repo-name>`: the human gives it, or `git -C <checkout> remote get-url origin` shows it (without `.git`). Its page `<repo>/releases` lists the releases. No clone is needed.

```sh
curl -fLO <repo>/releases/download/v<version>/askfolio-chat.js
curl -fLO <repo>/releases/download/v<version>/askfolio-chat.js.map   # optional
git ls-remote <repo> 'refs/tags/v<version>^{}'   # the commit of the tag, first column, for the pin
```

The files land in the current directory; copy them as below. A `404` means that version has no release, or the file name is wrong: do not guess another, build instead.

### A build

Build the commit you need, not whatever is checked out: the commit of the local service (usually `HEAD`), or the tag or commit the human named. Check it out first and check `HEAD` before the build, so that the pin names what was built.

```sh
git -C <checkout> switch --detach <commit>   # the tag or commit you need; skip it to build HEAD
git -C <checkout> rev-parse HEAD             # must print that commit
git -C <checkout> status --porcelain         # should print nothing; otherwise say so in your report
cd <checkout> && pnpm install --frozen-lockfile && pnpm build
```

This needs Node 26 and the pnpm version of `packageManager` in `<checkout>/package.json`. Node 26 bundles neither pnpm nor corepack: install that version with `npm install -g pnpm@<version>`. Run the build even if `dist` already exists: only a build at `HEAD` makes the pin below true. The file is `<checkout>/packages/widget/dist/askfolio-chat.js`.

### Copy and pin

- **Copy it** into the folder the site's generator copies unchanged (section 3.1), so that it is served at `/assets/askfolio-chat.js`. Do not edit it and do not pass it through the site's bundler. `askfolio-chat.js.map` next to it is optional: without it, a browser's developer tools only report a missing source map. Add `assets/askfolio-chat.js -text` (with the file's path in your site) to the site's `.gitattributes`: with `core.autocrlf` on Windows, git would otherwise change its line ends at a later checkout, and the copy would no longer match the file it came from.
- **Pin it.** Write the version and the commit next to it, in `assets/askfolio-chat.js.version`, and commit both files on the branch:

  ```text
  @askfolio/widget <version>
  commit <commit>
  ```

  For a release, `<version>` is the release's version and `<commit>` the commit of its tag (the first column of the `ls-remote` line of "A release"). For a build, `<version>` comes from `node -p "require('<checkout>/packages/widget/package.json').version"`, `<commit>` from `git -C <checkout> rev-parse HEAD`. The first line names the package of the repository the file comes from; there is no npm package, so do not try to install one.
- **Upgrade** by repeating this section. The copy never changes by itself. Health reports only the service's version. When that version has a release and the service was deployed from it, its tag names the commit and the release has the file. Otherwise, or when you do not know which build the operator deployed, only the human can tell you the commit the service was built from: build from that one.

## 3. Embedding

### 3.1 Where things go

Put the element and the scripts in the site's shared layout, so that they reach every page, and put the file in the folder that is copied unchanged. These are examples of the two places, not an exhaustive list; any generator has them.

- **Plain HTML.** The file goes in `assets/`. The markup goes in each page, before `</body>`. Serve the folder with any static server (`python -m http.server 4000`, or `py` for `python` on Windows, gives `http://localhost:4000`). Opening the page as `file://` does not work: it has no usable origin, and browsers refuse module scripts there.
- **Jekyll.** The file goes in `assets/` at the root. The markup goes in `_layouts/default.html`, or in an include it uses; a theme from a gem keeps its layouts in the gem, so copy the layout into the repository to override it, or use the theme's own include hook. Write the script path as `{{ '/assets/askfolio-chat.js' | relative_url }}`. `bundle exec jekyll serve` prints `http://127.0.0.1:4000`.
- **Hugo.** The file goes in `static/assets/`, not in the root `assets/`, which is the input of Hugo Pipes and is not copied as is. The markup goes in `layouts/baseof.html` (before Hugo 0.146, `layouts/_default/baseof.html`), or in the base template the theme uses, overridden under the project's `layouts/`. Write the path as `{{ "assets/askfolio-chat.js" | relURL }}`. Raw HTML in Markdown content is dropped by default, so put the buttons in a template or a shortcode. `hugo server` gives `http://localhost:1313`.
- **Astro.** The file goes in `public/assets/`. The markup goes in the shared layout, and the script needs `is:inline`, or Astro tries to process it: `<script is:inline type="module" async src="/assets/askfolio-chat.js"></script>`. `astro dev` gives `http://localhost:4321`.
- **Next.js, static export** (`output: "export"`). The file goes in `public/assets/`. The element goes in the `<body>` of `app/layout.tsx` (Pages Router: `pages/_app.tsx`), with the plain tag next to it: `<script type="module" async src="/assets/askfolio-chat.js"></script>`. `next/script` is the alternative. In TypeScript, declare `askfolio-chat` among the JSX intrinsic elements. Write a boolean attribute as `hide-when-unavailable=""`. `next dev` gives `http://localhost:3000`, and so does `npx serve out` for the export.

A site served under a sub-path (a GitHub Pages project site, for example) needs that prefix on the two script paths; the `relative_url` and `relURL` helpers above add it, and the other cases need it by hand.

The markup:

```html
<askfolio-chat service-url="http://localhost:8787" scope="all"
  contact-url="mailto:contact@example.com" privacy-url="/privacy/" hide-when-unavailable></askfolio-chat>

<script type="module" async src="/assets/askfolio-chat.js"></script>
<script type="module" src="/assets/askfolio-buttons.js"></script>
```

Keep `service-url` in one place (the generator's configuration, if it has one), because it changes for production. Without a generator it is repeated in every page, so list those files in your report. `contact-url` and the wording behind `privacy-url` are stop points (section 6): until the human answers, leave `contact-url` out.

`privacy-url` must lead to a page that exists (section 4.4). On plain HTML, make it a folder with an `index.html` and write `/privacy/`: `python -m http.server` does not serve `privacy.html` at `/privacy`, and the folder works on every host. With a generator, write the URL it produces; Next's export writes `privacy.html` unless `trailingSlash` is set. A site with one page per language gets one privacy page per language, each page linking to its own, and leaves `lang` out where the page's `<html lang>` already gives the right language (section 3.2).

A full page load starts the widget over: the panel closes and the conversation and the session are gone, since nothing is written to storage. On a multi-page static site, that happens at every navigation. It is expected; mention it to the human. With client-side navigation, keep the element in a layout that survives it (Next's root layout, `transition:persist` on the element with Astro's `<ClientRouter />`).

### 3.2 Attributes

| Attribute | Default | Meaning |
|---|---|---|
| `service-url` | required | Absolute `http(s)` URL of the service, without credentials, query or fragment. Missing or invalid: the element renders nothing and logs one console error. |
| `scope` | `all` | Default scope: `all`, `profile` or `project:<id>`. An invalid value falls back to `all`, with a console warning. |
| `lang` | see below | Language of the widget's own text: `en` or `fr`. |
| `contact-url` | none | `http(s):` or `mailto:` link, or a path. Shown when the service is unavailable, the budget is exhausted or a limit is reached (a quota, or the visitor's daily limit). |
| `privacy-url` | none | `http(s):` link, or a path. Shown in the panel's privacy notice. |
| `hide-when-unavailable` | absent | When present, nothing is rendered if the service is unavailable or the budget exhausted at page load, until the next load. When absent, a muted launcher opens the notice and the contact link. |
| `no-launcher` | absent | When present, there is no floating button: the panel opens only through `open()`, so the site must provide its own button. |

`lang`: when it is absent or another value, the widget uses `fr` if the `lang` of `<html>` starts with `fr`, and `en` otherwise. So set it only when that is wrong. A site with a language toggle sets the attribute when the visitor switches; the change applies at once. It is never sent to the service, and the agent answers in the language of the question.

### 3.3 Project ids

A scope button needs the id of a project that is in the snapshot the service loaded. `GET /v1/health` does not give them. Read them from:

- `<checkout>/snapshot/manifest.json`, `projects[].id` with `title` and `tier`: the snapshot the local service loads. Read only this file there;
- or `<workspace>/askfolio.yaml`, `projects[].id`: what the owner declared, which may be ahead of the last push.

Ids follow `^[a-z0-9][a-z0-9-]{0,63}$`, and the scope is `project:<id>`. Match them with the site's projects, each on its own page or in its box on a single page. A project of the site that the snapshot does not hold gets no button. When the match is not evident, ask the human; never guess an id. A well-formed id that the snapshot does not hold passes in the page and fails at the first question (`invalid_scope`).

### 3.4 Buttons

One button per project, on its page or in its box, and one job-offer button where it fits (the contact section or the CV page, for example). They start `hidden`, so that a page without a service never shows them:

```html
<!-- On a project page, or in a project's box -->
<button class="ask" data-scope="project:billing-engine"
  data-draft="What was the hardest technical problem in this project?" hidden>Ask about this project</button>

<!-- Where it fits -->
<button class="ask" data-view="job-offer" hidden>Check my fit with your job offer</button>
```

`data-draft` is placed in the input and is never sent until the visitor sends it. Write it in the page's language. A `summary-only` project answers from its card alone, so give it a draft its card can answer. Style these buttons like the site's own, and if a site rule sets `display` on buttons, add `button.ask[hidden] { display: none; }`, or they show when they should not.

The script, in a file so that a Content Security Policy needs no hash for it (`/assets/askfolio-buttons.js`, in the same folder as the widget):

```js
await customElements.whenDefined("askfolio-chat");
const chat = document.querySelector("askfolio-chat");
if (chat !== null) {
  const sync = () => {
    const off = chat.state === "unavailable" || chat.state === "budget-exhausted";
    for (const button of document.querySelectorAll("button.ask")) button.hidden = off;
  };
  chat.addEventListener("askfolio:statechange", sync);
  sync();
  document.addEventListener("click", (event) => {
    const button = event.target.closest("button.ask");
    if (button === null) return;
    const { scope, draft, view } = button.dataset;
    chat.open({ scope, draft, view });
  });
}
```

If the widget file fails to load, this script waits forever and the buttons stay hidden. `chat.state` is `unavailable` until the first health answer, so they appear only once the service has answered. With client-side navigation, new buttons also need a `sync`: add `new MutationObserver(sync).observe(document.body, { childList: true, subtree: true });` inside the `if`.

Opening with a scope other than the current conversation's starts a new conversation, with a divider in the panel when the previous one had messages. An `open()` with no scope uses the `scope` attribute, so after a project button, the floating launcher and the job-offer button do that too.

### 3.5 The element's API

- `open({ scope, draft, view })`: shows the panel. All options are optional; `view` is `"chat"` or `"job-offer"`. `close()` hides it and does not abort a turn in flight. `state` is read-only.
- States: `unavailable`, `idle`, `waiting`, `streaming`, `verifying`, `limited`, `budget-exhausted`, `error`.
- Events are dispatched on the element and they bubble. They carry no message text, only its length and the metadata below, so a host script such as analytics that listens to them receives no conversation:

  | Event | `detail` |
  |---|---|
  | `askfolio:open` | `{ scope, view, hasDraft }` |
  | `askfolio:close` | `{}` |
  | `askfolio:message` | `{ role, kind, scope, length, conversationId?, turnId?, validation? }` |
  | `askfolio:error` | `{ code, httpStatus? }`; `code` is an API error code, `network_error` or `stream_dropped` |
  | `askfolio:statechange` | `{ state, previous }` |

### 3.6 Theming

Set these custom properties on the element or an ancestor, in the site's CSS. No other host CSS reaches the widget, which lives in a Shadow DOM. The colour defaults below are the light ones; the widget has its own dark defaults under `prefers-color-scheme`, and a colour you set applies to both. So a site with a dark mode sets its colours for each mode, and a site that is always dark sets them once, all of them, `--askfolio-color-error` included.

| Property | Default | Purpose |
|---|---|---|
| `--askfolio-font-family` | `system-ui, sans-serif` | All text |
| `--askfolio-font-size` | `15px` | Base size, never below 12 px |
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
| `--askfolio-panel-width` | `400px` | Panel width (full width below a 480 px viewport) |
| `--askfolio-panel-height` | `min(640px, 85vh)` | Panel height (full height below a 480 px viewport) |
| `--askfolio-offset` | `20px` | Distance of launcher and panel from the bottom-right corner |
| `--askfolio-z-index` | `2147483000` | Stacking |

Keep the text and surface colours readable together: the AI disclosure is drawn with them. Keep the accent-contrast colour readable on the accent too.

The launcher sits in the bottom-right corner. If the site has its own fixed element there, such as a back-to-top button or a cookie notice, move one of them: `--askfolio-offset` for the widget, the site's CSS for its own. Only a look at the page shows this, so check it at the first check of section 5.

## 4. The site's side of security

### 4.1 Content Security Policy

Only if the site sets one: look for `<meta http-equiv="Content-Security-Policy">` in the layouts, and for headers in the host's configuration (`_headers`, `netlify.toml`, `vercel.json`, `next.config.*`). A site with no policy needs none for the widget; do not add one unasked. GitHub Pages cannot set headers, so there it can only be the `<meta>`, which must come before the scripts. Merge these entries into the existing directives, keeping what is already there:

```text
script-src 'self' https://challenges.cloudflare.com;
frame-src https://challenges.cloudflare.com;
connect-src 'self' http://localhost:8787;
```

- `script-src`: the site serves the widget, and the widget loads Cloudflare's Turnstile script on the first open. `frame-src`: Turnstile's challenge is an iframe. `connect-src`: `<service-url>`, which changes for production.
- A policy with only `default-src` needs care: adding `script-src` stops the fallback for scripts, so copy the sources of `default-src` into each new directive.
- An inline script would need its own hash. That is why the buttons' script of section 3.4 is a file.
- The widget uses no image, font or external stylesheet, so `img-src` and `font-src` need nothing for it.

**`style-src`.** The widget adds one `<style>` element to its shadow root, and that is its only CSS. A policy that restricts `style-src` (or only `default-src`, with no `style-src`) applies to it, by the CSP specification, unless the policy allows `'unsafe-inline'` or the hash of that text. A nonce cannot work, since the widget sets none. Blocked, the widget still runs, but unstyled: the launcher and the panel are no longer fixed in the corner. This comes from the code and the specification; it has not been checked in a browser yet, and Cloudflare's CSP page names no `style-src` entry for Turnstile. So check it: the first check of section 5 covers it. To allow it:

- the hash, which keeps the policy strict and must be recomputed whenever the copy of the widget changes. In the page's console:

  ```js
  const text = document.querySelector("askfolio-chat").shadowRoot.querySelector("style").textContent;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`;
  ```

- or `'unsafe-inline'`, which is simpler and weakens a policy that did not have it. If the site's policy does not have it, do not add it without telling the human.

### 4.2 Origins

`ASKFOLIO_ALLOWED_ORIGINS` lists the exact origins allowed to open sessions and send messages (section 1.3). Locally, it includes `<origin>`, in `<checkout>/.env`. In production, it is every origin the site is served from, `https` only, such as `https://example.com,https://www.example.com`, in the service's production configuration (section 7).

### 4.3 Turnstile hostnames

Nothing to do locally: the test keys work on any hostname, and the service does not check the hostname under a test secret. In production, the Turnstile widget in Cloudflare lists the site's hostnames, and the service accepts a token only if its hostname is the host of an allowed origin. So both lists must cover the same hosts. This is a stop point (section 6). The site itself holds no Turnstile key.

### 4.4 Notices and the privacy page

The widget displays these itself, in English and French; the site only must not hide them:

- the AI disclosure, permanently, in every state and view;
- the privacy notice, above the input of an empty conversation, with a link when `privacy-url` is set; above the job-offer form, the same link follows the sentence that says the offer is neither stored nor logged;
- the job-offer notice, next to the upload control, and the job-offer disclaimer, in every report.

The privacy page at `privacy-url` is the site's. The owner is the data controller, so it must state:

- the controller and a contact (the stop point of `contact-url` covers it too);
- the purposes (answering questions, abuse prevention, improving the content) and the legal basis (legitimate interest; the visitor's request for an offer analysis);
- the processors: the LLM provider (by default OpenRouter and the upstream inference host its routing selects), OpenAI (the judge, for answers about private projects), Cloudflare (Turnstile), Fly.io (hosting) and Convex (state store, EU region), adjusted if the owner's deployment differs;
- that the cards are written by the owner's local agent, which sends the filtered content of every project, `private` and `summary-only` included, to its model provider, from the owner's machine;
- transfers outside the EU (United States) and their safeguards, which depend on the owner's agreements with the processors: leave them for the human to state;
- retention: the question log, which holds the visitor's questions but not the answers, and no text for job offers, 30 days (or the owner's `ASKFOLIO_LOG_RETENTION_DAYS`, if they changed it); the conversations (the questions and the answers, kept as the assistant's context), deleted when their session expires or 24 hours after their last activity, by a clean-up that runs every hour; IP addresses only as daily-salted hashes; PDFs and offer text never stored;
- the visitor's rights (access, erasure, objection) and the right to complain to the supervisory authority (the CNIL in France);
- a request not to share sensitive personal data in the chat.

The widget keeps its session token in the page's memory and writes nothing to the browser's storage, no cookie and no Web Storage. `docs/06-security-and-abuse.md` section 10 states the facts on storage and consent; whether a banner is needed is the owner's conclusion as controller, not yours, so do not write that none is needed. You may draft the page from this list, marked as a draft on the branch; the wording is a stop point (section 6). The list covers the assistant only. What the rest of the site loads (an embedded iframe, analytics) is for the human to add, so do not write that the site collects nothing else without asking. This list is a specification, not legal advice.

## 5. The checks

Run them on `<origin>`, against the local service, with the test keys. All but these two commands need a browser. If you have none, run the commands, ask the human to do the rest, and report which checks you did not see yourself.

```sh
curl -s http://localhost:8787/v1/health
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Origin: <origin>' -H 'Content-Type: application/json' -d '{"turnstileToken":"XXXX.DUMMY.TOKEN.XXXX"}' http://localhost:8787/v1/sessions
```

The second one must print `201`: it opens a session the way the widget does, with the dummy token of the test keys. It calls Cloudflare's verification endpoint, which is free, and it needs no model.

In the browser, start by running this in the console. It gives you the element and logs its errors:

```js
const chat = document.querySelector("askfolio-chat");
chat.addEventListener("askfolio:error", (e) => console.log(e.detail));
```

Then:

1. **Health is reachable from the page.** `chat.state` is `"idle"`. A round launcher sits fixed in the bottom-right corner, styled, and nothing of the site overlaps it (section 3.6). The project and job-offer buttons are visible. The console shows no Content Security Policy violation.
2. **A session opens.** Open the panel with the launcher. The Turnstile test challenge passes by itself, Send stops showing "Checking that you are human…", and no `askfolio:error` is logged. The network panel shows `POST /v1/sessions` answering `201`. Read what is visible, with a screenshot or `getClientRects()`: the shadow root's `textContent` holds the hidden "The human check failed" even when all is well.
3. **One question in one project scope gets an answer.** Click a project button. The draft is in the input and nothing was sent. Send it. The state goes through `waiting` and `streaming` back to `idle` (`verifying` too for a `private` project), and the answer appears with a Sources list. A browser's network list can report `POST /v1/chat` as aborted once the answer is complete: the widget closes the stream after its last event, so that is not a failure. This is a paid model call on the owner's key, so ask one question only, and prefer a `public` project, which needs no judge call. Run no `askfolio eval` for this.
4. **The job-offer button opens the form.** It shows the form with the job-offer notice above it. Do not submit it: an analysis is paid, and it is optional.
5. **With the service stopped, the widget shows `unavailable`.** Stop the service with `docker compose -f <checkout>/deploy/docker-compose.yml stop askfolio` and reload the page. `chat.state` is `"unavailable"`, the buttons are hidden, and the rest of the page works. With `hide-when-unavailable` there is no launcher; without it, the launcher is muted and the panel says "The assistant is currently unavailable." with the contact link. Then `docker compose -f <checkout>/deploy/docker-compose.yml start askfolio` and reload. If the stack is not yours to stop, `chat.setAttribute("service-url", "http://localhost:1")` in the console gives the same state; a reload restores the page.

The other degraded states are optional. Each one needs a change in `<checkout>/.env`, `up -d askfolio`, and the original value back afterwards:

| State | How | Cost |
|---|---|---|
| `budget-exhausted` | `ASKFOLIO_DAILY_BUDGET_USD=0` (the manual kill switch), then reload the page | None |
| `limited` | A low `ASKFOLIO_SESSION_MAX_MESSAGES`, then one question more than that | Paid calls |
| `limited` at the visitor's limit | `ASKFOLIO_VISITOR_DAILY_BUDGET_USD=0.01`, then questions. Each answer adds its cost to the visitor's share: from 50 % the gauge shows "You have used N% of your daily limit.", and at 100 the answer stays and the state is `limited` with "You have reached your limit for today. You can ask again from HH:MM." (00:00 UTC in local time). Ask again until the notice appears: how many questions it takes depends on their price, an ordinary short answer adding from a few percent to a few tens, so a share below 50 after one question, and no gauge, is expected | Paid calls: about 0.01 USD in all, plus the last answer |
| Human check failed | The always-fail keys `2x00000000000000000000AB` and `2x0000000000000000000000000000000AA` | None |

### When a check fails

| What you see | Likely cause | Fix |
|---|---|---|
| No launcher, `chat.state` is `"unavailable"`, a console error about `service-url` | The attribute is missing or invalid | Section 3.2 |
| No launcher, `customElements.get("askfolio-chat")` is `undefined` | The script did not load: wrong path, sub-path, or `script-src` | Sections 3.1 and 4.1 |
| No launcher or a muted one, state `unavailable`, with the service running | `connect-src` blocks health, the wrong `service-url`, or `snapshot: null` | Sections 4.1 and 1.1 |
| An unstyled launcher in the page's flow | `style-src` blocks the widget's `<style>` | Section 4.1 |
| "The human check failed", `askfolio:error` with `turnstile_failed` | `script-src` or `frame-src` blocks Turnstile, or the site key and the secret do not match | Sections 4.1 and 1.2 |
| "The assistant cannot be reached", `network_error`, a CORS error in the console, while health works | `<origin>` is not allowed: the browser sees the `403` of the preflight as a network failure | Section 1.3 |
| State `unavailable` once the panel opens, `service_unavailable` | The service cannot reach Cloudflare to verify the token | Check the machine's network |
| "Something went wrong", `invalid_scope` | A project id that the snapshot does not hold | Section 3.3 |
| `limited`, `rate_limited` | Too many sessions from one address: 20 an hour by default (`ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR`), and repeated reloads with an open panel add up | Wait, or raise it in `.env` |
| `budget-exhausted` | The local daily budget is spent (`ASKFOLIO_DAILY_BUDGET_USD`) | It resets at 00:00 UTC, or at a restart with memory state |
| `limited`, "You have reached your limit for today" | Your address spent its daily ceiling (`ASKFOLIO_VISITOR_DAILY_BUDGET_USD`, set below the daily budget in `.env`; `deploy/.env.example` sets the two equal): every local check comes from one address | It resets at 00:00 UTC, or at a restart with memory state; or set it back to the daily budget's value in `.env` |

## 6. Stop points

At each of these, stop and ask the human; continue only with their answer. If you have nothing else to do on the branch, end with the question.

- **Stop point: the production Turnstile widget and its hostnames.** Ask the human to create the Turnstile widget in the Cloudflare dashboard, with the hostnames the site is served from (`example.com`, `www.example.com`), and to put its keys in the service's configuration (section 7). It needs their Cloudflare account, and only they know the hostnames the site will really use. Local work does not wait for it.
- **Stop point: the production service URL.** Ask which URL the site's `service-url` and `connect-src` must hold. The service and its domain are the owner's deployment, and nothing in the site's repository tells you. A wrong value ships a dead widget or points visitors at someone else's service. Local work does not wait for it either.
- **Stop point: the contact address shown to visitors.** Ask which address or page `contact-url` must hold. It is published in the page source and shown to every visitor, so it is the owner's choice. If the site already shows a contact, propose it; an address found in a repository or in `owner.emails` is not that choice until they confirm it. Until they answer, leave the attribute out: the widget then shows no contact link.
- **Stop point: the wording of the privacy page.** Show the draft and ask the human to approve it. The owner is the data controller and answers for the text, and it must match their real deployment. A draft may stay on the branch, marked as such; it is not published before they approve.
- **Stop point: going live.** Any push of the site's repository is going live: GitHub Pages and similar hosts publish on push, and the branch holds local values until section 7 is done. Never push on your own. Ask with the branch, its diff and the open stop points in hand. An approval covers that one push.

Also ask, as they come up:

- a key the service needs (section 1.2): the human writes it in `<checkout>/.env`;
- the owner path's own stop points (section 1.2);
- a project of the site that does not clearly match an id (section 3.3);
- a site policy that would have to be weakened (section 4.1).

At the end of the local work, report: the branch, nothing pushed; the pinned version and commit; each check and its result, with those you did not see yourself; `<origin>` and what you changed in `<checkout>/.env`; the stop points answered, and those still open.

## 7. Production, later

The local integration comes first. Production needs the owner's deployment (`docs/12-operator-guide.md` sections 8 and 12), whose every push needs their explicit approval. Once the human gives the values, only these change:

| What | Local | Production | Where |
|---|---|---|---|
| `service-url` | `http://localhost:8787` | `https://askfolio.example.com` | The site |
| `connect-src`, if the site has a policy | `http://localhost:8787` | The same production URL | The site |
| `contact-url`, `privacy-url` | Stop points | The approved values | The site |
| `ASKFOLIO_ALLOWED_ORIGINS` | `<origin>` | `https://example.com,https://www.example.com` | `<workspace>/fly.toml`, `[env]` |
| `ASKFOLIO_TURNSTILE_SITE_KEY` | The test site key | The key of the production widget | `<workspace>/fly.toml`, `[env]` |
| `ASKFOLIO_TURNSTILE_SECRET` | The test secret | The secret of the production widget | `fly secrets`, set by the human |

In production the service refuses to start on a test key or an `http` origin, so a local page cannot talk to the production service. The real challenge runs only on the site's real origin: the browser check there (the launcher, a session, one question) is the human's, after they publish, and it is the first time a real Turnstile token is produced. `curl -s <service-url>/v1/health` is the check you can run before that.
