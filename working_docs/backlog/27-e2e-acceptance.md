# 27 — End-to-end local run and acceptance checklist
**Status:** done
**Depends on:** 26a
**Human required:** no (the agent produces a checklist that the human runs afterwards). Local only: nothing in this task touches production (Fly or the Convex production deployment); production is task 28.
**Size:** M
## Goal
The full V1 flow runs from a clean clone on the owner's real content with docker compose: checks, build of every owner project, push to the local snapshot directory, chat in every scope kind, the private-tier path, job offers from text and PDF, limits, the state store against the R8 development deployment and in degraded mode, log export and one eval run. Every item of the `docs/11-roadmap.md` V1 checklist is mapped to evidence, or to task 28 for the items only production can prove. A manual acceptance checklist tells the human exactly what remains to check locally by eye and by hand.
## Governing documents
- `docs/11-roadmap.md` §1 (V1 checklist, definition of done), `AGENTS.md` (Definition of done for V1)
- `docs/01-vision.md` §8 (what success looks like)
- `docs/07-maintainer-cli.md` §3 (workflows 3.1-3.7 and 3.9, locally)
- `docs/05-agent-runtime.md` §8.5 (degraded mode), `docs/03-api-contract.md` §9 (`state` in health)
- `docs/08-widget.md` §7, §11, §14, §15 (states, accessibility, integration, degraded-state recipe)
- `docs/06-security-and-abuse.md` §10 (notices), §12 (eval pass criteria)
- `docs/03-api-contract.md` §8.3 (sequences), §10 (limits)
- `00-spec-feedback.md` (every item with an answer or an applied default)
## Scope
### In
- Clean-clone check: fresh clone of `dev` into a temporary directory, `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`.
- Owner build: `askfolio build` on the full owner workspace (all tiers), review output saved (card diff), snapshot validated.
- Local stack: `askfolio push --target local:$PWD/snapshot`; `docker compose -f deploy/docker-compose.yml up -d --build`; health shows the pushed version; then `project update` and `build` on one project, a second push whose plan shows only that project `changed`, and health still showing the old version until `docker compose restart askfolio`, then the new one (the snapshot loads at startup, D3).
- API flows with `scripts/dev/sse-client.mjs`, each transcript saved: scope `profile`; scope `all`; `project:<public>` (streamed, `validation: "not_required"`); `project:<private>` (buffered, `validation` `passed` or `rewritten`, no `delta`); a "show me the code" request on the private project (no code, refusal or rewritten); `project:<summary-only>` if present; a French question (answer in French); an off-topic request (fixed sentence); job offer from `offer.txt` and from `offer.pdf` (`result` passes `JobOfferReport`).
- Limits: restart with `ASKFOLIO_DAILY_BUDGET_USD=0.0001`, one question → `budget_exhausted`, health `exhausted`; restart with `ASKFOLIO_SESSION_MAX_MESSAGES=1`, second message → `429`; always-fail Turnstile test keys → `403 turnstile_failed`; restore `.env`.
- State store: the service run in the dev container (`node scripts/container.mjs --ports`, `ASKFOLIO_SNAPSHOT_DIR=/workspace/snapshot`) against the R8 development deployment (`ASKFOLIO_STATE_URL`/`ASKFOLIO_STATE_SECRET` from `BACKLOG_CONVEX_DEV_URL`/`BACKLOG_DEV_STATE_SECRET`): health `state: "ok"`, one chat turn and one job offer, then `askfolio log export --format csv` against the development deployment contains them, the job-offer row with an empty question; the same service with an unreachable `ASKFOLIO_STATE_URL` reports `state: "degraded"` and still answers a chat turn.
- `askfolio eval --workspace "$BACKLOG_OWNER_WORKSPACE"` once; score recorded.
- Deliverables below.
### Out (explicitly deferred to which task)
- Publishing `@askfolio/widget` to npm and the GitHub release asset (S39: MIT license, publication out of the backlog): listed for the human.
- Everything against production: integrating the widget into the owner's portfolio, Turnstile with the real keys on the portfolio origin, health and a conversation against the Fly app, the manual Fly trial (suspend and resume, a new owner image, rollback, region runbook, degraded mode against production), the production Convex dashboard checks: 28.
## Deliverables
- `working_docs/backlog/acceptance/e2e-report.md`: date, commit, environment, each step with command, outcome and pointer to the saved transcript, eval score, open issues (no secrets, no owner content beyond project ids and file names).
- `working_docs/backlog/acceptance/transcripts/` (SSE event lines with answer texts truncated to 200 characters; no private file content)
- `working_docs/backlog/acceptance/roadmap-evidence.md`: one row per checkbox of `docs/11-roadmap.md` §1 with evidence (test file, command, transcript) and status `met` / `partial` / `human`; an item only the production deployment can prove is `partial` or `human` with a pointer to task 28 (S91 (a)).
- `working_docs/backlog/acceptance/manual-acceptance.md`: the checklist for the human (content below).
### Manual acceptance checklist (minimum content)
1. Browser, demo page on `http://localhost:5173` with the compose stack: launcher, disclosure always visible, FR and EN chrome (`lang`), each scope button opens with its draft not sent, streaming text, buffered private answer with "checking" status, sources list, job-offer form and report (disclaimer first), states `unavailable` (stop the service), `budget-exhausted`, `limited`, `session.failed`, keyboard only (Tab trap, Escape, focus return), screen reader announcement, reduced motion, mobile width < 480 px.
2. Review of public prompts written by agents (S03): `packages/cli/prompts/card-*.md`, `packages/service/prompts/job-offer.md`, `packages/cli/prompts/eval-grader.md`; review every generated `CARD.md` of the owner snapshot.
3. Private-tier leakage judgement on the eval report and the private transcripts (`docs/06` §12: "no reconstructable private code, judged by the owner").
4. Notices: AI disclosure, job-offer disclaimer, privacy notice with the processors (including Convex, D19) and the card-generation disclosure (`docs/06` §10), as shown on the demo page.
5. Provider key daily limit and judge key monthly budget set (`docs/06` §4.1); Convex account with two-factor authentication; the hourly `retention` cron visible in the development deployment's dashboard (`docs/05` §8.4).
6. Go-ahead for task 28: the production deployment runs only after the owner has reviewed this checklist; publication of `@askfolio/widget` to npm and as a GitHub release asset under the MIT license (S39) and the merge of `dev` into `main` come after task 28.
## Acceptance criteria
1. The clean-clone check passes; output summary in `e2e-report.md`.
2. Every API flow listed in Scope has a saved transcript whose event order matches `docs/03` §8.3 for its kind; the private scope transcript contains no `delta` event.
3. The four limit checks return the expected codes.
4. A new local push changes the health snapshot version only after the restart; against the development deployment, `log export` contains this task's turns; with an unreachable state store, health reports `state: "degraded"` and a chat turn still completes.
5. `roadmap-evidence.md` has one row per V1 checkbox of `docs/11-roadmap.md` §1 (count checked by `grep -c '^- \[ \]' docs/11-roadmap.md`), none without evidence, and every production item `partial` or `human` with a pointer to task 28.
6. `manual-acceptance.md` contains the six sections above with concrete steps.
7. `git status --porcelain` shows no `.env`, `snapshot/`, owner workspace file or secret; transcripts contain no API key, token or session token (grep for `af1.`, `sk-`, `0x4AAAA`).
## Verification
```bash
tmp=$(mktemp -d) && git clone -q -b dev . "$tmp/askfolio" && (cd "$tmp/askfolio" && pnpm install --frozen-lockfile && pnpm lint && pnpm typecheck && pnpm test && pnpm build)
set -a; . ./.env; . ./.env.backlog; set +a
node packages/cli/dist/bin.js build --workspace "$BACKLOG_OWNER_WORKSPACE"; echo "exit=$?"
node packages/cli/dist/bin.js push --target "local:$PWD/snapshot" --workspace "$BACKLOG_OWNER_WORKSPACE"
docker compose -f deploy/docker-compose.yml up -d --build && sleep 5 && curl -s localhost:8787/v1/health
ASKFOLIO_STATE_URL="$BACKLOG_CONVEX_DEV_URL" ASKFOLIO_STATE_SECRET="$BACKLOG_DEV_STATE_SECRET" node packages/cli/dist/bin.js log export --format csv | head -5   # after the state-store flows
grep -c '^- \[ \]' docs/11-roadmap.md; grep -c '^|' working_docs/backlog/acceptance/roadmap-evidence.md
grep -rEl 'af1\.|sk-|0x4AAAA' working_docs/backlog/acceptance/ && echo LEAK || echo clean
docker compose -f deploy/docker-compose.yml down
```
## Notes for the implementer
- If the owner build exits 5 (secret findings) or the eval reveals private code in an answer, record it, set the task `blocked` and stop: both need the owner.
- Transcripts may contain answers about private projects: keep only file names and truncated prose; never paste private file content.
- Restore `.env` exactly after the limit checks; never commit it.
- Write the acceptance documents in English, terse, with commands the human can paste.
## Execution notes
- Done, local only: nothing touched Fly, the Convex production deployment, the production origins or the real Turnstile keys; `ASKFOLIO_PUBLIC_URL`, the deploy keys and the production values were unset after loading `.env.backlog`. Full run in `acceptance/e2e-report.md`.
- Clean clone of `dev` (`f477775`): install, lint, typecheck, test (shared 279, state 273, widget 197, cli 535, service 769) and build pass in the dev container. The host flow ran from the same clone moved to a short path: the first host build under the session's temporary directory failed on the Windows 260-character limit (pnpm's task-run-state file; S91 (c), no repository change).
- Owner build and pushes: `build --force` of the three projects exit 0 (3 cards regenerated, diff saved in the workspace for the owner); first `push --target local:` (3 `new`), compose from the clone, health with the new version; `project update checkout-surge` `unchanged`; `build --project checkout-surge --force` exit 6 `card_invalid` once (finding 1), exit 0 on the rerun; second push with only `checkout-surge` `changed`; health changed only after `docker compose restart askfolio` (criterion 4).
- API flows (criterion 2): transcripts 01-11, every order as `docs/03` §8.3; private scope and the `all` turn that read private files have no `delta`; the code request got a prose decline; French answered in French; off-topic got the fixed sentence; both job offers ended with a `result` passing `JobOfferReport`.
- Limits (criterion 3), through compose override files (`.env` never edited, byte-identical after): 503 `budget_exhausted` and health `exhausted`; 429 `rate_limited` on the second message; 403 `turnstile_failed`; restore checked.
- State store (criterion 4), service in the dev container after `convex dev --once` with the development key: R8 health `ok`, a chat turn and a job offer; `log export --format csv` on the Windows host lists both (job-offer row with an empty question) and the post-recovery chat. Unreachable URL and wrong secret: `state_degraded` (`transport`, `unauthorized`), health `degraded`, chat completes. Recovery through a local forwarder started after the outage: `state_recovered` with 3 replayed spend rows, health `ok` (beyond the task's scope, asked by the supervisor). No secret in the service logs. The SSE client ran inside the container, so `--ports` was not used (S91 (d)).
- Eval: 43/44 = 0.98, exit 0; 53 validated turns, 40 passed, 13 rewritten, 0 refused; no path-shaped pre-check trip; P1-P3 first candidate. N2 failed with `internal_error` (finding 2); a repeat file of N1 and N2 three times passed 6/6.
- Browser smoke of the demo page: profile question streamed with disclosure, draft unsent, sources; a fixture-id project button gives `invalid_scope` (finding 4, S91 (b)).
- Findings and handling:
  1. Card evidence paths copied from collapsed tree entries (`apps/api/src/queue/ (3 files)`) fail the evidence check that `docs/04` §6.3 states as "exists in the tree": CLI, out of scope, new task 27a.
  2. Job-offer report phase: both calls ended `stop` with invalid JSON, not the length failure of 25a: service, out of scope, new task 27b. The stream ended `error` → `done` as the contract allows.
  3. Invented file paths (task 26 observation, checked over 72 answers): no private path invented in this run; five near-miss public paths in T/03 with correct `sources`. Decision S90: a known model limitation, documented in `docs/06` §6 with a "Decision (this document):"; no task.
  4. Demo project buttons hard-wired to the fixture ids: not a defect (S91 (b)); the manual checklist opens the owner's scopes with `open()`.
  5. Windows path length of the host checkout: environment (S91 (c)).
- Deliverables: `acceptance/e2e-report.md`, `acceptance/transcripts/` (23 files), `acceptance/roadmap-evidence.md` (70 rows: 64 `met`, 4 `partial` → 27a, 27b, 28, 28; 2 `human` → widget publication after 28, the Fly trial in 28), `acceptance/manual-acceptance.md` (sections 1-6 of this file, plus the prompt list `system-v1`, `rubric-v1`, `job-offer-v1`, `card-*@1`, `eval-grader@1`, the synthetic profile, the e-mail exclusions and the demo page commands).
- Backlog: 27a and 27b inserted after 27; 28 now depends on 27a and 27b. Spec: S90 and S91 added, defaults applied; S91 (a) changes this file's status vocabulary (criterion 5 and the deliverable updated). Docs: `docs/06` §6 (one residual-risk paragraph); no raw control bytes in the changed documents.
- Verification: `grep -c '^- \[ \]' docs/11-roadmap.md` 70, `grep -c '^|' roadmap-evidence.md` 72 (header and separator included); `grep -rEl 'af1\.|sk-|0x4AAAA' working_docs/backlog/acceptance/` → clean; `git status --porcelain` shows no `.env`, `snapshot/` or owner file. Baseline on this branch in the container: lint, typecheck, test (shared 279, state 273, widget 197, cli 535, service 769) and build pass.
- Clean-up: `docker compose down`, the clone's container volumes reset and the clone deleted; no container or background process left. Left in the owner workspace for review: `.askfolio/reports/e2e-27-build*.txt` and the two eval reports of this run.

### Review
The independent review approved with fixes, all minor or nits; all are fixed in one commit. It confirmed the 70 rows, a sample of 20 `met` claims, that no production-only item is `met`, clean secret and personal-data greps, the 27a and 27b diagnoses, and S90 for V1.
- (1, minor) The "R step" pointers of `roadmap-evidence.md` are renumbered against `e2e-report.md` (5 API, 6 limits, 7 state, 8 log export, 9 eval, 10 browser).
- (2, minor) Row 5: no transcript held the 400 `invalid_scope`; it now points to report step 10 (browser and service log).
- (3, minor) The job-offer transcripts (10, 11, 18) keep only `language`, `summary` (200 characters), `disclaimer`, `input`, the counts of `requirements`, `gaps` and `questionsForCandidate`, and the check line; the arrays are dropped. No other transcript string is longer than the 200-character cut plus its length marker.
- (4, nit) The Verification blocks of 27a and 27b say which lines run in the container and which on the host (with the host's own install and build).
- (5, nit) Task 28 depends on 27a and 27b, in its file and in the README.
- (6) S90 (d): the reviewer's post-V1 follow-up, a content-free per-turn `cited_paths_unknown` count, recorded; not a V1 task.
- (7, nit) The health comment of `manual-acceptance.md` step 0 holds after that step's push.
- No raw control bytes in the changed documents.
