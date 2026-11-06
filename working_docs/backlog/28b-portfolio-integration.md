# 28b — Portfolio integration and browser checks of production
**Status:** blocked
**Depends on:** 28, 36, 38, 39, 40, 42 (42 takes the internal paths out of the answers before visitors read them; 40 removes the widget's built-in suggestions before a copy reaches the site; 36 gates public exposure: the off-topic residual risk of task 35; 38 replaces the development content before the portfolio opens; 39 prepares and validates the integration branch against the local service)
**Human required:** yes: the owner's site repository (`dayrisea.github.io`) and a browser on the portfolio origin, the only place a real Turnstile token can be produced (S38). The agent runs the machine-side and Convex-side checks with the owner.
**Size:** S
## Goal
The widget is embedded in the owner's portfolio and talks to the production service that task 28 deployed. Turnstile passes with the real keys on the portfolio origin. One conversation per scope and one PDF job-offer analysis succeed from the browser. The service's resident set after that analysis is measured against the `docs/06` §7 budget, `log export` from production shows the rows, and the owner sees the hourly `retention` cron in the Convex dashboard.
## Governing documents
- `docs/08-widget.md` §1 (embedding, CSP), §14 (integration recipe), §5 to §7 (lifecycle, Turnstile, states)
- `docs/06-security-and-abuse.md` §4.3 (Turnstile hostname), §7 (memory budget, redone in task 28), §10 (notices the integrator displays)
- `docs/03-api-contract.md` §4 (sessions), §9 (health)
- `docs/05-agent-runtime.md` §8.4 (retention cron)
- `docs/07-maintainer-cli.md` §2.8 (`log export`), §3.7 step 4 (open the portfolio)
- `docs/11-roadmap.md` §1.7 (integration recipe including the CSP entries)
- `00-spec-feedback.md` S38 (testing production)
- Task 28: its Execution notes (production values, runbook O2, O3 and O4 (f), Follow-ups)
## Scope
### In
- Portfolio integration (task 28 O2), in the owner's site repository. It starts from the local branch that task 39 prepared and validated against the local service: `feat/askfolio-widget`, cut from the site's `dev`, holds the file, the buttons, the theme and the privacy pages, in English and French. That branch is switched to the production values below, then the owner publishes it (GitHub Pages publishes from `main`). The branch is the reference; this is the shape of what it holds:

```html
<askfolio-chat service-url="https://redacted-fly-app.fly.dev" scope="all"
  contact-url="mailto:<contact e-mail>" privacy-url="/privacy/" hide-when-unavailable></askfolio-chat>

<!-- In each project's box, on the English and the French page -->
<button class="ask" data-scope="project:checkout-surge"
  data-draft="What was the hardest technical problem in this project?" hidden>Ask about this project</button>
<button class="ask" data-view="job-offer" hidden>Check my fit with your job offer</button>

<script type="module" async src="/assets/askfolio-chat.js"></script>
<script type="module" src="/assets/askfolio-buttons.js"></script>
```

- CSP (`docs/08` §1), only if the site sets one. On GitHub Pages that means a `<meta http-equiv="Content-Security-Policy">`, since headers cannot be set. Merge these entries into it:

```text
script-src 'self' https://challenges.cloudflare.com;
frame-src https://challenges.cloudflare.com;
connect-src 'self' https://redacted-fly-app.fly.dev;
```

  The buttons' script is a file, so it needs no hash. The page also needs the privacy notice of `docs/06` §10 at `privacy-url`, and the AI disclosure stays visible (rule 13).
- The CSP `style-src` follow-up of task 28. The widget adds a `<style>` element to its shadow root (`packages/widget/src/lifecycle.ts`), so a policy that restricts `style-src` blocks it unless it allows `'unsafe-inline'` or the style's hash. Check it in the browser. If it applies, correct the CSP sentence of `docs/08` §1 (and the §14 recipe) in this task.
- Browser checks on `https://dayrisea.github.io` (task 28 O3, S38):
  - the launcher appears: health reachable, real site key;
  - the Turnstile challenge passes and the session is created;
  - one question per scope: `profile`, `project:checkout-surge`, and the `summary-only` `project:social-media-coach`, which must answer from its card alone. Production holds no `private` project since task 38, so the judged path is not exercised here;
  - one PDF job-offer analysis.
- After the PDF analysis (agent, with the owner): the service's resident set on the machine (`VmRSS`, `VmHWM`, `RssAnon`, `RssFile`) against the `docs/06` §7 budget. Then `log export` from production, which must list the rows of these turns.
- Task 28 O4 (f): the owner opens the production deployment's Convex dashboard (Schedules, Cron jobs) and sees `retention`, hourly at minute 7 (`docs/05` §8.4). The production deploy key has no read permission (`deployment:data:view`), so the agent cannot check it.
### Out (explicitly deferred to which task)
- Publication of `@askfolio/widget` to npm and as a GitHub release asset (S39) and the merge of `dev` into `main`: the owner, after this task.
- The owner's refinement of the profile (task 27e follow-up) and the neutral pronoun (task 28a).
## Optional: test before publishing
To check against production before the site is public:
1. The owner maps `dayrisea.github.io` to `127.0.0.1` in `C:\Windows\System32\drivers\etc\hosts` (administrator rights).
2. Serve a dummy page holding the snippet over HTTPS on port 443, with a certificate trusted locally for that name: `mkcert -install`, then `mkcert dayrisea.github.io`, and any static HTTPS server using that certificate.
3. Open `https://dayrisea.github.io` in the browser and run the browser checks against production. The origin and the Turnstile hostname are the real ones, so nothing in production changes.
4. Clean up right after the test. `mkcert -install` adds a certificate authority that the whole system trusts: remove it with `mkcert -uninstall`. Remove the hosts entry too: once the site is published, a forgotten entry hides the real site on this machine.
## Deliverables
- The integration in the owner's site (outside this repository) and, if needed, the CSP correction in `docs/08`.
- Execution notes: the outcome of each browser check, the resident set read on the machine, the `log export` row count (no row content), the cron seen in the dashboard.
## Acceptance criteria
1. The widget appears on the published portfolio, and with the service unreachable it hides (`hide-when-unavailable`, rule 1).
2. Turnstile passes with the real keys on the portfolio origin, and a session is created.
3. One answer per scope (`profile`, `project:checkout-surge`, `project:social-media-coach`); the `summary-only` one answers from its card alone. One PDF job-offer analysis ends with a report.
4. The resident set after the PDF analysis is recorded against the `docs/06` §7 budget; `log export` from production prints the new rows and exits 0.
5. The owner has seen the `retention` cron in the Convex dashboard.
6. The CSP `style-src` question is settled: either nothing restricts styles on the portfolio, or `docs/08` §1 and §14 are corrected.
## Verification
Host, with the owner, after the browser checks. Values come from `.env.backlog`; nothing is printed that is secret.
```bash
set -a; . ./.env.backlog; set +a
curl -s "$ASKFOLIO_PUBLIC_URL/v1/health"   # snapshot, budget ok, state ok
fly machine list -a "$BACKLOG_FLY_APP"     # one machine (redacted-machine-1 at the end of task 38)
fly ssh console -a "$BACKLOG_FLY_APP" -C "sh -c 'for p in /proc/[0-9]*; do grep -q \"dist/main.js\" \$p/cmdline 2>/dev/null && grep -E \"VmRSS|VmHWM|RssAnon|RssFile\" \$p/status; done'"
ASKFOLIO_STATE_URL="$BACKLOG_CONVEX_PROD_URL" ASKFOLIO_STATE_SECRET="$BACKLOG_PROD_STATE_SECRET" node packages/cli/dist/bin.js log export --format json | node -e 'const a=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(a.length, [...new Set(a.map(r=>r.scope))])'
```
## Notes for the implementer
- Production at the end of task 38: `https://redacted-fly-app.fly.dev`, machine `redacted-machine-1` in `cdg`, release `v9`, image `registry.fly.io/redacted-fly-app:20261106T135227Z-0c7f3f64`, snapshot `20261106T134500Z` (the owner's real content). Check `fly machine list` first: a later push or the region runbook may have changed the id.
- Switching the branch to production: `service-url`, and the HTML comment next to it that calls it the local value, are in four files: `index.html`, `fr/index.html`, `privacy/index.html` and `fr/privacy/index.html`.
- Before publishing, the owner approves the privacy pages (task 39 left this open), the transfer safeguards wording included: it is still in brackets, and no provider's terms were checked for it. Then remove the draft banner, "(draft)" in the `<title>` and the brackets, decide on `noindex`, and consider a link between the two languages and `hreflang`, as the main pages have.
- At the end of task 39 the site sets no Content Security Policy. If that still holds, criterion 6 is settled by "nothing restricts styles on the portfolio".
- The question log is untrusted visitor input: count rows and scopes, never paste content (`docs/06` §9).
- Model calls cost money: one turn per scope and one PDF analysis are enough.
- **The owner's scope, 2026-11-06.** First finish and verify the widget's functional scope. Task 43 (limits), task 44 (headless client) and any styling options are a later worksite, not part of this task. Whether the site is then published with the widget is still the owner's choice: this task's optional path tests production before publishing. Ask at the start of the task.
- **How to work with the owner here.** When the owner has to look at something (the privacy pages, the safeguards wording, the site in a browser), stop everything else and say so plainly: what to open, what to decide, and that you are waiting. One thing at a time: no other work running, and no other information in the same message.
## Execution notes
- Blocker: waiting for the owner's portfolio site to be published.
