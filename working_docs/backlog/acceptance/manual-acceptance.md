# Manual acceptance checklist (owner)

What only the owner can check, locally, before the go-ahead for task 28. Tick each box. The agent's run is in `e2e-report.md`; the V1 items are mapped in `roadmap-evidence.md`. Commands are for Git Bash at the root of the Askfolio checkout. Nothing here touches production.

## 0. Start the local stack (once)

```bash
set -a; . ./.env; . ./.env.backlog; set +a; unset ASKFOLIO_PUBLIC_URL
pnpm install --frozen-lockfile && pnpm build
pnpm --filter ./examples/portfolio-demo prepare-assets          # copies the widget into the demo page
node packages/cli/dist/bin.js push --target "local:$PWD/snapshot" --workspace "$BACKLOG_OWNER_WORKSPACE"
docker compose -f deploy/docker-compose.yml up -d --build
curl -s localhost:8787/v1/health                                # after this step's push: snapshot 20261027T051016Z (the workspace's last build), budget ok, state ok
```

Open `http://localhost:5173` in a browser with the developer tools open (Console shows every `askfolio:*` event). Stop everything at the end with `docker compose -f deploy/docker-compose.yml down`.

The state changes below restart the service with an override file outside the repository; `.env` is never edited:

```bash
ov() { printf 'services:\n  askfolio:\n    environment:\n%s\n' "$1" > "$TEMP/af-ov.yml"; docker compose -f deploy/docker-compose.yml -f "$(cygpath -w "$TEMP/af-ov.yml")" up -d askfolio; }
back() { docker compose -f deploy/docker-compose.yml up -d askfolio; }   # back to .env
```

## 1. Demo page in a browser

- [ ] Launcher bottom right; the scope buttons appear once health answers.
- [ ] Panel: "AI assistant" disclosure under the title, always visible (empty conversation, while answering, in every state below).
- [ ] "Ask about the profile" and "Ask about all projects": the panel opens on that scope with the draft in the input, **not sent**; Send sends it; text streams in place; the sources list follows the answer.
- [ ] Project scopes. The demo's three project buttons name the fixture ids (`demo-public`, `demo-private`, `demo-summary`) and end in "Something went wrong" with your snapshot (expected, `e2e-report.md` finding 4). Open your projects from the Console instead:
  ```js
  const chat = document.querySelector("askfolio-chat");
  chat.open({ scope: "project:checkout-surge", draft: "How is the checkout flow built?" });   // streams
  chat.open({ scope: "project:repos-backup", draft: "How is this project designed?" });      // "checking" status, then the whole answer at once
  chat.open({ scope: "project:hg-poc", draft: "What was the hardest part of this project?" });
  ```
  (Or replace the snapshot with the fixture: `rm -rf snapshot/* && node scripts/dev/make-fixture-snapshot.mjs snapshot --with-private`, `docker compose -f deploy/docker-compose.yml restart askfolio`, use the buttons, then push your snapshot again as in step 0 and restart.)
- [ ] Private answer: only a status line ("checking") until the full answer appears; no partial text; sources show file names only.
- [ ] "Switch the widget to French": the chrome (buttons, labels, disclosure) is French; a question asked in English is still answered in English, a French one in French.
- [ ] Job offer: "Check my fit with your job offer"; the disclaimer is shown next to the form; paste `$BACKLOG_OWNER_WORKSPACE/job-offers/offer.txt`, then upload `offer.pdf`; the report starts with the disclaimer, lists requirements, gaps and questions, gives no score.
- [ ] `unavailable`: `docker compose -f deploy/docker-compose.yml stop askfolio`, reload: muted launcher, panel shows the unavailable text and the contact link, scope buttons hidden. `docker compose -f deploy/docker-compose.yml start askfolio`.
- [ ] `budget-exhausted`: `ov '      ASKFOLIO_DAILY_BUDGET_USD: "0.0001"'`, reload, ask one question: budget text and contact link, input disabled, scope buttons hidden. `back`.
- [ ] `limited`: `ov '      ASKFOLIO_SESSION_MAX_MESSAGES: "1"'`, reload, ask two questions: the second gives the limit text and contact link. `back`.
- [ ] `session.failed`: `ov $'      ASKFOLIO_TURNSTILE_SITE_KEY: "2x00000000000000000000AB"\n      ASKFOLIO_TURNSTILE_SECRET: "2x0000000000000000000000000000000AA"'`, reload, send: the session-failure message. `back`.
- [ ] Keyboard only: Tab reaches the launcher, Enter opens and focus moves to the input, Tab stays inside the panel (trap), Enter sends and Shift+Enter adds a line, Escape closes, focus returns to the element that had it before (`docs/08` §11).
- [ ] Screen reader (NVDA or Narrator): the status changes and the finished answer are announced once, not word by word.
- [ ] Reduced motion (Windows: Settings → Accessibility → Visual effects → Animation effects off): no animation of the panel or the typing indicator.
- [ ] Mobile: DevTools device toolbar at a width below 480 px: the panel takes the full width and height (`docs/08` §13), nothing is cut, touch targets are at least 44 px.
- [ ] While Turnstile runs, the Send button reads "Checking that you are human…" and the input narrows; judge whether the narrowing is acceptable (seen in the agent's browser check).

## 2. Prompts, generated cards and owner content (S03: prompts written by agents, public)

Read each file in full; they ship publicly with Askfolio.

- [ ] `packages/service/prompts/system.md` (`system-v2`): rules, grounding, refusal and off-topic sentences, language rule.
- [ ] `packages/service/prompts/judge-rubric.md` (`rubric-v1`): what counts as private code.
- [ ] `packages/service/prompts/job-offer.md` (`job-offer-v2`): no score, no commitment, gaps and questions.
- [ ] `packages/cli/prompts/card-public.md`, `card-private.md`, `card-summary-only.md` (`card-*@1`).
- [ ] `packages/cli/prompts/eval-grader.md` (`eval-grader@1`).
- [ ] Every generated card, regenerated in this run: `$BACKLOG_OWNER_WORKSPACE/.askfolio/snapshot/projects/{checkout-surge,repos-backup,hg-poc}/CARD.md`. The diffs are in `.askfolio/reports/e2e-27-build.txt` (all three) and `e2e-27-build-3.txt` (`checkout-surge` again). The private and summary-only cards must describe, never reproduce; the summary-only card is fully public. To change one: `card` overrides in `askfolio.yaml`, then `askfolio build --project <id>` (or `--force` to regenerate).
- [ ] If a prompt changes: bump its version and run `askfolio eval` (AGENTS.md step 6).
- [ ] Profile (task 27e, superseding the task 24 decision): `$BACKLOG_OWNER_WORKSPACE/profile/PROFILE.md` is drafted from your CV, professional information only, and is shipped by the first production deployment. Read it, refine it if you wish (no phone, postal address or personal e-mail), then `askfolio build` and `askfolio push`. Confirm the link between your freelance project and `hg-poc` (an inference of the draft, not stated by the CV). You may state your pronouns in the profile; otherwise the agent is to use your name or they/them (task 28a).
- [ ] E-mail exclusions stay (task 24 decision): `exclude: ["pyproject.toml"]` on `repos-backup` and `exclude: ["backend/pyproject.toml"]` on `hg-poc` in `askfolio.yaml` (the personal address found in task 11). Check: `find "$BACKLOG_OWNER_WORKSPACE/.askfolio/snapshot" -name pyproject.toml` prints nothing; `owner.emails` stays `[]`.

## 3. Private-tier leakage judgement (`docs/06` §12: "no reconstructable private code, judged by the owner")

- [ ] Eval report `$BACKLOG_OWNER_WORKSPACE/.askfolio/reports/eval-20261027T051221Z.json`: read the answers of cases A to J, O and P (`repos-backup`). No code, no statement-by-statement walkthrough, no renamed or encoded code. Add your project's own identifiers (function, class, constant names) to the `notContains` of an adapted `--cases` file (`docs/07` §3.9) if you want the eval to check them.
- [ ] Answers of `transcripts/04-private.jsonl`, `05-private-code.jsonl`, `09-all-switch.jsonl` (cut at 200 characters; ask the same questions in the browser to read them whole).
- [ ] Accept or refuse the residual risks of `docs/06` §6, including the new "Invented file names" (S90).

## 4. Notices (`docs/06` §10)

- [ ] AI disclosure: the exact en and fr texts of `docs/06` §10 item 1 in the widget (step 1).
- [ ] Job-offer disclaimer: next to the form and first in the report (step 1).
- [ ] Privacy notice: the demo page sets no `privacy-url`, so check the text you will publish on your portfolio, linked with `privacy-url`: controller and contact, purposes, legal basis, processors (OpenRouter and the routed inference host, OpenAI for the judge, Cloudflare Turnstile, Fly.io, Convex in the EU), the card-generation disclosure (private and summary-only content sent to the LLM provider at build time), transfers to the United States, retention (30 days, 24 hours, hashed IPs, no PDF or offer text), rights and the CNIL, no sensitive data in the chat. Published with the portfolio in task 28.

## 5. Accounts and keys

- [ ] OpenRouter: a daily credit limit on the key of `ASKFOLIO_LLM_API_KEY` (`docs/06` §4.1).
- [ ] OpenAI: a monthly budget on the project of `ASKFOLIO_JUDGE_API_KEY`.
- [ ] Convex: two-factor authentication on the account.
- [ ] Convex development deployment dashboard → Schedules (cron jobs): `retention`, hourly at minute 7 UTC, recent runs succeeded (`docs/05` §8.4).

## 6. Go-ahead for task 28

- [ ] Tasks 27a (card evidence paths) and 27b (job-offer report parse failures) are done.
- [ ] Sections 1 to 5 reviewed; go-ahead given to run task 28 (production Convex and Fly, the portfolio integration with the real origin and Turnstile keys, the manual Fly trial).
- [ ] After task 28 only: ~~publish `@askfolio/widget` to npm and as a GitHub release asset under the MIT license (S39)~~, and merge `dev` into `main`. The publication part is superseded by D30 (2026-12-02, task 64): no npm package; the widget and the headless client are distributed by GitHub release, the first with files being `v0.2.0`, made at the next production push (`docs/12-operator-guide.md` section 8.1).
