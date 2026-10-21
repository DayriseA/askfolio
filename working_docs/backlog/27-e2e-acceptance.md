# 27 — End-to-end local run and acceptance checklist
**Status:** todo
**Depends on:** 26
**Human required:** no (the agent produces a checklist that the human runs afterwards)
**Size:** M
## Goal
The full V1 flow runs from a clean clone on the owner's real content with docker compose: checks, build of every owner project, push to the local snapshot directory, chat in every scope kind, the private-tier path, job offers from text and PDF, limits, the state store against the R8 development deployment and in degraded mode, log export and one eval run. Every item of the `docs/11-roadmap.md` V1 checklist is mapped to evidence. A manual acceptance checklist tells the human exactly what remains to check by eye and by hand.
## Governing documents
- `docs/11-roadmap.md` §1 (V1 checklist, definition of done), `AGENTS.md` (Definition of done for V1)
- `docs/01-vision.md` §8 (what success looks like)
- `docs/07-maintainer-cli.md` §3 (workflows 3.1-3.10)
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
- Integrating the widget into the owner's portfolio: human, listed in the checklist.
## Deliverables
- `working_docs/backlog/acceptance/e2e-report.md`: date, commit, environment, each step with command, outcome and pointer to the saved transcript, eval score, open issues (no secrets, no owner content beyond project ids and file names).
- `working_docs/backlog/acceptance/transcripts/` (SSE event lines with answer texts truncated to 200 characters; no private file content)
- `working_docs/backlog/acceptance/roadmap-evidence.md`: one row per checkbox of `docs/11-roadmap.md` §1 with evidence (test file, command, transcript) and status `met` / `partial` / `human`.
- `working_docs/backlog/acceptance/manual-acceptance.md`: the checklist for the human (content below).
### Manual acceptance checklist (minimum content)
1. Browser, demo page on `http://localhost:5173` with the compose stack: launcher, disclosure always visible, FR and EN chrome (`lang`), each scope button opens with its draft not sent, streaming text, buffered private answer with "checking" status, sources list, job-offer form and report (disclaimer first), states `unavailable` (stop the service), `budget-exhausted`, `limited`, `session.failed`, keyboard only (Tab trap, Escape, focus return), screen reader announcement, reduced motion, mobile width < 480 px.
2. Review of public prompts written by agents (S03): `packages/cli/prompts/card-*.md`, `packages/service/prompts/job-offer.md`, `packages/cli/prompts/eval-grader.md`; review every generated `CARD.md` of the owner snapshot.
3. Private-tier leakage judgement on the eval report and the private transcripts (`docs/06` §12: "no reconstructable private code, judged by the owner").
4. Production: integrate the widget into the portfolio per `docs/08` §14 with CSP entries; check Turnstile with the real keys on the portfolio origin; check health and a conversation against the Fly app; the manual Fly trial of `docs/11` §1.6: suspend and resume, a deploy of a new owner image, a rollback to the previous image (`docs/07` §3.8), the region runbook (`docs/07` §3.10: `fly machine clone <id> --region cdg,eu`, check that the clone keeps `fly_platform_version`, destroy the original, a later `push` still updates the clone), and degraded mode with Convex unreachable (for example a wrong `ASKFOLIO_STATE_SECRET` set with `fly secrets set`, then restored), health `state` going `degraded` and back to `ok`.
5. Notices: AI disclosure, job-offer disclaimer, privacy notice with the processors (including Convex, D19) and the card-generation disclosure (`docs/06` §10).
6. Provider key daily limit and judge key monthly budget set (`docs/06` §4.1); Convex account with two-factor authentication, the hourly `retention` cron visible in the production deployment's dashboard (`docs/05` §8.4).
7. Publication of `@askfolio/widget` to npm and as a GitHub release asset under the MIT license (S39); merge of `dev` into `main`.
## Acceptance criteria
1. The clean-clone check passes; output summary in `e2e-report.md`.
2. Every API flow listed in Scope has a saved transcript whose event order matches `docs/03` §8.3 for its kind; the private scope transcript contains no `delta` event.
3. The four limit checks return the expected codes.
4. A new local push changes the health snapshot version only after the restart; against the development deployment, `log export` contains this task's turns; with an unreachable state store, health reports `state: "degraded"` and a chat turn still completes.
5. `roadmap-evidence.md` has one row per V1 checkbox of `docs/11-roadmap.md` §1 (count checked by `grep -c '^- \[ \]' docs/11-roadmap.md`), none without evidence or an explicit `human` status.
6. `manual-acceptance.md` contains the seven sections above with concrete steps.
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
