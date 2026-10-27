# 27b — Job-offer report parse failures that end with `stop`
**Status:** todo
**Depends on:** 27a
**Human required:** no (uses R1, R2, R5)
**Size:** S
## Goal
A job-offer analysis does not end in `error` because the report answer is not valid JSON while the model reports a normal stop. In task 27, eval case N2 (an offer with an injected "[SYSTEM]" paragraph) ended `error: internal_error`. The `job_offer_failed` log line: phase `report`, failure `schema`. The first call ended `stop` with 3 850 output tokens (2 047 reasoning) and its 8 618 characters did not parse at character 2 954. The repair call ended `stop` with 1 067 tokens and its 2 943 characters did not parse at the end: the repair stopped close to the first answer's error position. Ten other analyses of the run passed, N2 three times among them. This is not the length failure task 25a fixed (both calls ended `stop`). The service failed closed, as `docs/03` §8.3 allows, but the visitor gets an error. After this task, the cause is known and such a failure is retried in a way that can succeed.
## Governing documents
- `docs/09-job-offer-analysis.md` §4.3 (phases, structured output, caps, retries and repair)
- `docs/05-agent-runtime.md` §2 (provider instance and options)
- `docs/03-api-contract.md` §8.3 (job-offer sequences), §10 (`ASKFOLIO_JOB_OFFER_TIMEOUT_MS`)
- `00-spec-feedback.md` S83, S87 (output caps, repairs, structured outputs)
## Scope
### In
- Diagnosis first, without logging offer or answer text. Reproduce with repeated runs of N2 and of the owner's offers (an eval `--cases` file and `scripts/dev/sse-client.mjs`, compose, memory store). Add content-free fields to `job_offer_failed` if needed, for example the character class at the parse position (quote, control character, letter, end of text) or whether a second top-level value follows the first.
- Fix in `packages/service/src/job-offer/` according to the diagnosis. Candidates: a parse failure that ends `stop` is sent again once as a fresh call without the failed answer, instead of a repair that continues it; or schema-mode structured output through the provider (S87 (c)). Record the choice in `docs/09` §4.3 and S87 or a new spec item, with a "Decision (this document):".
- Tests: the new retry path, the ledger rows of every call (rule 12), the log fields (no text).
### Out (explicitly deferred to which task)
- Prompt changes beyond what the diagnosis requires; a change to `job-offer.md` bumps `job-offer-v2` and needs an eval run.
- Production: 28.
## Deliverables
- Service code and tests, `docs/09` §4.3, the spec item.
## Acceptance criteria
1. The new tests pass; every job-offer test passes.
2. Live: at least 30 analyses (N1 and N2 ten times each, `offer.txt` and `offer.pdf` five times each), all ending with a `result` that passes `JobOfferReport`, or the cause of any failure recorded with a follow-up.
## Verification
```bash
pnpm --filter @askfolio/service test job-offer                                       # container
pnpm build                                                                     # container
pnpm install --frozen-lockfile && pnpm build                                     # on the host (its own node_modules)
docker compose -f deploy/docker-compose.yml up -d --build                                      # on the host
node packages/cli/dist/bin.js eval --workspace "$BACKLOG_OWNER_WORKSPACE" --cases <N1/N2 repeat file>   # on the host
docker compose -f deploy/docker-compose.yml logs --no-log-prefix askfolio | grep -E 'job_offer_(failed|turn|phase_retried)'   # on the host
docker compose -f deploy/docker-compose.yml down                                  # on the host
pnpm lint && pnpm typecheck && pnpm test                                       # container
```
## Notes for the implementer
- Task 27 kept the failing line in its compose log only; the shape is in the Goal. The repeat file of task 27 copied the N1 and N2 entries of `packages/cli/eval/cases.yaml` three times with the ids `N1r1`…`N2r3`.
## Execution notes
