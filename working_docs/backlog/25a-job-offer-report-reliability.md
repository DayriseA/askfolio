# 25a — Job-offer report reliability
**Status:** todo
**Depends on:** 25
**Human required:** no (uses R1, R5)
**Size:** S
## Goal
A job-offer analysis through the compose stack of task 25 delivers its report every time the offer is readable. During task 25, about one PDF offer in three to seven ended with `job_offer_failed { phase: "report", failure: "schema", errorClass: null }` after a correct extraction (2548 characters), and the log could not say why. After this task, phase C retries a truncated answer at the larger output cap instead of treating it as a schema failure, a repair that runs out of length escalates the same way, and every remaining failure is diagnosable from the log without logging any offer or answer content.
## Governing documents
- `docs/09-job-offer-analysis.md` §4 (phases A, B and C, structured outputs, post-processing, validation), §7 (failures)
- `docs/05-agent-runtime.md` §2.3 (usage), §2.4 (retries and timeouts)
- `docs/10-configuration-reference.md` §2.6 (job-offer limits); the named constants `JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS` (4000) and `JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS` (8000) of `@askfolio/shared`
- `docs/06-security-and-abuse.md` §9 (logging and privacy: no offer text, no answer content in logs), `AGENTS.md` rule 9
- `00-spec-feedback.md` S49 (output cap of the report), S83 (a) structured phases, (c) the repeat with the rejection reason, (k) what is logged
## Scope
### In
- Diagnosis in the log: `job_offer_failed` of `packages/service/src/job-offer/run.ts` (the `stopped` helper) gains the phase call's `finishReason` and, for a schema failure, the Zod `issues` as paths and messages only (never values, never the answer text, never the offer), capped in number and length; the same fields for the repair call. `docs/09` §7 or S83 (k) records the new fields.
- Length handling in `runStructuredPhase` (`packages/service/src/job-offer/phases.ts`): a call that ends with `finishReason === "length"` and whose text does not parse is a length failure, not a schema failure, whether its text is empty or not; it is retried once at `JOB_OFFER_LENGTH_RETRY_MAX_OUTPUT_TOKENS`, without the repair note. A repair call (attempt 2) that ends on length escalates to that larger cap too, once per phase. A length failure after the larger cap stays `length`. Every call still reports its ledger record through `onCall`.
- Review of the phase C prompt (`packages/service/prompts/job-offer.md`) length targets (summary, evidence, gaps, per-requirement text) against the 4000-token cap and the `JobOfferReport` limits; if the prompt changes, bump its version and record the eval note of `AGENTS.md` step 6 for task 26.
- Unit tests with the mock model: a truncated non-empty JSON answer with `finishReason: "length"` is retried at 8000 and succeeds; a repair that ends on length escalates; a real schema failure (complete answer, wrong shape) still gets the repair note; the log line carries `finishReason` and issue paths and never the answer or offer text (marker check as in the existing logging tests).
### Out (explicitly deferred to which task)
- Changing the default model or the provider options: owner decision, not this task. Eval runs: 26.
## Deliverables
- `packages/service/src/job-offer/phases.ts`, `run.ts` (and `prompts/job-offer.md` if its targets change), their tests under `packages/service/test/job-offer/`
- The owning document updated for the new log fields and the length rule (`docs/09` §4 or §7, S83)
## Acceptance criteria
1. The unit tests above pass, and the existing job-offer tests still pass.
2. Live, through `docker compose -f deploy/docker-compose.yml` with the owner snapshot (local push, restart): at least 10 PDF offers (`offer.pdf` of the owner workspace) and 10 text offers (`offer.txt`) each end with a `result` that passes `JobOfferReport` and `done.status: "ok"`. Any failure is listed in execution notes with its `phase`, `failure`, `finishReason` and issue paths, and its cause; the target is no failure.
3. No `job_offer_failed` or `job_offer_turn` line contains offer text or answer content (grep the compose log for the offer's marker words).
## Verification
```bash
node scripts/container.mjs pnpm --filter @askfolio/service test -- job-offer
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
# on the host, after pnpm install --frozen-lockfile && pnpm build
set -a; . ./.env; . ./.env.backlog; set +a
node packages/cli/dist/bin.js push --target "local:$PWD/snapshot" --workspace "$BACKLOG_OWNER_WORKSPACE"
docker compose -f deploy/docker-compose.yml up -d --build && sleep 10 && curl -s localhost:8787/v1/health
for i in $(seq 1 10); do node scripts/dev/sse-client.mjs --url http://localhost:8787 --origin http://localhost:5173 --job-offer-pdf "$BACKLOG_OWNER_WORKSPACE/job-offers/offer.pdf" | tail -1; done
for i in $(seq 1 10); do node scripts/dev/sse-client.mjs --url http://localhost:8787 --origin http://localhost:5173 --job-offer-text "$BACKLOG_OWNER_WORKSPACE/job-offers/offer.txt" | tail -1; done
docker compose -f deploy/docker-compose.yml logs askfolio | grep -E '"event":"job_offer_(failed|turn)"' | grep -o '"phase":[^,]*,"failure":[^,]*\|"finish":"[a-z]*"' | sort | uniq -c
docker compose -f deploy/docker-compose.yml down
```
## Notes for the implementer
- The cause seen in task 25: `runStructuredPhase` retries at the larger cap only when a length-finished answer is empty (a reasoning model that spent its budget); a length-finished answer that is truncated JSON goes to the schema repair at the same 4000-token cap, which tends to be cut again, and ends as `schema`.
- Each live analysis costs about 0.02 USD with the default model (task 25 measured 0.019); 20 runs stay well within `ASKFOLIO_DAILY_BUDGET_USD=2.00`. The per-IP job-offer quota `ASKFOLIO_RATE_JOB_OFFER_IP_PER_DAY` (default 20, `docs/10` §2.5) and the per-session one are just enough for 20 runs on a freshly restarted in-memory service (each run uses a new session); raise the daily one in `.env` if a run needs more, and restore it after.
- Issue messages from Zod may quote expected enum values or limits, never the received value; check that the logged form holds no answer content.
## Execution notes
