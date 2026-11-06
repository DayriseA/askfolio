# 28b — Verify production
**Status:** in-progress
**Depends on:** 28, 36, 38, 39, 40, 42 (42 is the last change to reach production before this check)
**Human required:** yes: a real Turnstile token needs a browser on an allowed origin (S38), the hosts entry and the local certificate authority are the owner's to set and to remove, and only the owner can see the Convex dashboard. The agent runs the machine-side checks.
**Size:** S
## Goal
The widget works end to end against production, from a test page that is never published. Turnstile passes with the real keys, one conversation per scope and one PDF job-offer analysis succeed, the service's resident set after that analysis is measured against the `docs/06` §7 budget, `log export` from production shows the rows, and the owner sees the hourly `retention` cron in the Convex dashboard.

This task closes the widget's functional scope. Nothing is published, and the owner's site is not touched.

**Why this task changed (the owner's decision, 2026-11-06).** It used to be "Portfolio integration and browser checks of production". The owner's portfolio is an independent project: another repository, another worksite, one client of Askfolio among others. It was the test site for the guide of task 39, and any site would have done. So integrating it leaves this backlog: the choice between the widget and a headless client, the redesign, the approval and clean-up of the privacy pages, and the publication all belong to that worksite. When it comes, it only asks for the site's address to be allowed on the instance. The site's branch `feat/askfolio-widget` belongs to the owner's repository, and nothing here depends on it.
## Governing documents
- `docs/08-widget.md` §1 (embedding, CSP), §5 to §7 (lifecycle, Turnstile, states), §14, §15 (the demo page)
- `docs/06-security-and-abuse.md` §4.3 (Turnstile hostname), §7 (memory budget, redone in task 28)
- `docs/03-api-contract.md` §4 (sessions), §9 (health)
- `docs/05-agent-runtime.md` §8.4 (retention cron)
- `docs/07-maintainer-cli.md` §2.8 (`log export`)
- `00-spec-feedback.md` S38 (testing production)
- Task 28: its Execution notes (production values, runbook O3 and O4 (f), Follow-ups)
## Scope
### In
- **The test page.** A local copy of `examples/portfolio-demo/`, with `service-url` set to the production address and `hide-when-unavailable`. It is served locally and never published. The production values are not committed: the demo in the repository keeps its local address.
- **The origin.** Production allows only the portfolio's address, in `ASKFOLIO_ALLOWED_ORIGINS` and as the Turnstile widget's hostname. By default the test simulates that address locally, and nothing in production changes:
  1. The owner maps `dayrisea.github.io` to `127.0.0.1` in `C:\Windows\System32\drivers\etc\hosts` (administrator rights).
  2. Serve the test page over HTTPS on port 443, with a certificate trusted locally for that name: `mkcert -install`, then `mkcert dayrisea.github.io`, and any static HTTPS server using that certificate (`examples/portfolio-demo/serve.mjs` serves plain HTTP on port 5173, so it does not do).
  3. The owner opens `https://dayrisea.github.io` in the browser. The origin and the Turnstile hostname are the real ones.
  4. Clean up right after the test. `mkcert -install` adds a certificate authority that the whole system trusts: remove it with `mkcert -uninstall`. Remove the hosts entry too: while it is there, it hides the real site on this machine.

  The alternative, if the owner prefers not to touch the hosts file and the trust store: a small test site with an address of its own, added to `ASKFOLIO_ALLOWED_ORIGINS` and to the Turnstile widget's hostnames, and removed afterwards. It changes production's configuration and the owner's Cloudflare dashboard. Ask the owner once, at the start.
- **Browser checks**, by the owner, one at a time:
  - the launcher appears: health reachable, real site key;
  - the Turnstile challenge passes and the session is created;
  - one question per scope: `profile`, `project:checkout-surge`, and the `summary-only` `project:social-media-coach`, which must answer from its card alone. Production holds no `private` project since task 38, so the judged path is not exercised here;
  - one PDF job-offer analysis, with a synthetic offer;
  - the service unreachable, with production left running: the test page pointed at a closed port. With `hide-when-unavailable` the launcher hides, and without it the launcher is muted. The validation run of task 39 saw neither in a browser.
- **The CSP `style-src` follow-up of task 28.** The widget adds a `<style>` element to its shadow root (`packages/widget/src/lifecycle.ts`), so a policy that restricts `style-src` blocks it unless it allows `'unsafe-inline'` or the style's hash. Check it in the browser, with the policy of `docs/08` §1 in a `<meta http-equiv="Content-Security-Policy">` on the test page. If it applies, correct the CSP sentence of `docs/08` §1 and the §14 recipe.
- **After the PDF analysis (agent):** the service's resident set on the machine (`VmRSS`, `VmHWM`, `RssAnon`, `RssFile`) against the `docs/06` §7 budget. Then `log export` from production, which must list the rows of these turns.
- **Task 28 O4 (f):** the owner opens the production deployment's Convex dashboard (Schedules, Cron jobs) and sees `retention`, hourly at minute 7 (`docs/05` §8.4). The production deploy key has no read permission (`deployment:data:view`), so the agent cannot check it.
### Out (explicitly deferred to which task)
- Everything about the owner's portfolio: the portfolio's own worksite, outside this repository.
- Publication of `@askfolio/widget` to npm and as a GitHub release asset (S39) and the merge of `dev` into `main`: the owner, after this task.
- The owner's refinement of the profile (task 27e follow-up) and the neutral pronoun (task 28a).
- Task 43 (limits) and task 44 (headless client): a later worksite, which the owner opens.
## Deliverables
- If needed, the CSP correction in `docs/08`.
- Execution notes: the outcome of each browser check, the resident set read on the machine, the `log export` row count (no row content), the cron seen in the dashboard, and the clean-up done.
## Acceptance criteria
1. On the test page the launcher appears with the service reachable. With the service unreachable it hides (`hide-when-unavailable`, rule 1), and without that attribute it is muted.
2. Turnstile passes with the real keys on an allowed origin, and a session is created.
3. One answer per scope (`profile`, `project:checkout-surge`, `project:social-media-coach`); the `summary-only` one answers from its card alone. One PDF job-offer analysis ends with a report.
4. The resident set after the PDF analysis is recorded against the `docs/06` §7 budget; `log export` from production prints the new rows and exits 0.
5. The owner has seen the `retention` cron in the Convex dashboard.
6. The CSP `style-src` question is settled: `docs/08` §1 and §14 match what the browser did.
7. Nothing is left behind: the hosts entry and the certificate authority are gone, or the test site's origin and hostname are, and production's configuration is what it was.
## Verification
Host, with the owner, after the browser checks. Values come from `.env.backlog`; nothing is printed that is secret.
```bash
set -a; . ./.env.backlog; set +a
curl -s "$ASKFOLIO_PUBLIC_URL/v1/health"   # snapshot, budget ok, state ok
fly machine list -a "$BACKLOG_FLY_APP"     # one machine
fly ssh console -a "$BACKLOG_FLY_APP" -C "sh -c 'for p in /proc/[0-9]*; do grep -q \"dist/main.js\" \$p/cmdline 2>/dev/null && grep -E \"VmRSS|VmHWM|RssAnon|RssFile\" \$p/status; done'"
ASKFOLIO_STATE_URL="$BACKLOG_CONVEX_PROD_URL" ASKFOLIO_STATE_SECRET="$BACKLOG_PROD_STATE_SECRET" node packages/cli/dist/bin.js log export --format json | node -e 'const a=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(a.length, [...new Set(a.map(r=>r.scope))])'
```
## Notes for the implementer
- **How to work with the owner here.** When the owner has to do or look at something, stop everything else and say so plainly: what to open, what to do, and that you are waiting. One thing at a time: no other work running, and no other information in the same message.
- **The agent does not solve the challenge.** The Turnstile challenge and the browser checks are the owner's; the hosts file and the certificate authority too, since they change the system's settings.
- Production values: see the end of task 42's execution notes. Check `fly machine list` first: a later push or the region runbook may have changed the machine's id.
- The question log is untrusted visitor input: count rows and scopes, never paste content (`docs/06` §9).
- Model calls cost money: one turn per scope and one PDF analysis are enough. The PDF is synthetic, with no personal data.
## Execution notes
- Until 2026-11-06 this task waited for the owner's portfolio to be published. It no longer does.
