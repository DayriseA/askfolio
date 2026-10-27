# 27c — The provider's key-limit refusal is a 403
**Status:** in-progress
**Depends on:** 27a
**Human required:** no (uses R1, R2, R3 test keys)
**Size:** S
## Goal
A key past its credit limit puts the service in the polite exhausted state. `docs/06` §4.1 and `docs/05` §2.4 say OpenRouter answers HTTP 402 past the key limit, and the service matches `statusCode === 402` only (`isProvider402`, `packages/service/src/agent/loop.ts`, used by the chat tool loop and by phases A and C of a job offer, `job-offer/phases.ts`). An independent review found that OpenRouter answers `403 Key limit exceeded` instead. With the R1 key past its daily limit, every chat turn ends `error service_unavailable`, every job offer too, health keeps `budget: "ok"` (`state/budget-mirror.ts`, `state/degraded-budget.ts`), the widget stays available instead of showing its `budget-exhausted` state (rule 1 degradation not triggered), and every turn calls the provider again. After this task, the key-limit 403 is exhaustion exactly like a 402: the flag is set, health says `exhausted`, sessions, chat and job offers get `budget_exhausted` until the documented reset, without any further provider call; any other 403 stays an error.
## Governing documents
- `docs/05-agent-runtime.md` §2.4 (provider 402), §9.3 (exhausted flag, reset)
- `docs/06-security-and-abuse.md` §4.1 (provider key spend limit), §13 ("Kill switch" test)
- `docs/03-api-contract.md` §2 (`budget_exhausted`), §8.3 (in-stream errors)
- `docs/08-widget.md` §5 (`budget-exhausted` state)
- `docs/10-configuration-reference.md` §1 (`ASKFOLIO_LLM_API_KEY`), if relevant
- `00-spec-feedback.md` S76 (a), (b), S80 (a), (h), S82 (b), (g); new item for this task
## Scope
### In
- Capture the real 403 first (status, content type, body), without any secret, before choosing the marker.
- One matcher for provider exhaustion: an HTTP 402 (unchanged) or an HTTP 403 with a key-limit marker of the body or the message, used by the chat tool loop (phase B included) and by phases A and C. A generic 403 (invalid key, forbidden model, moderation) is not exhaustion.
- Check the reset semantics against the documents (next 00:00 UTC, or when the provider accepts again) and record the decision.
- Docs: `docs/06` §4.1, `docs/05` §2.4 and §9.3, `docs/10` if relevant; a spec item with sub-questions (a), (b)….
- Tests: a 402 and the key-limit 403 exhaust, a generic 403 does not, on the chat and job-offer paths.
- Live (host, compose, R1/R2 from `.env`, R3 test keys, memory store), today only while the R1 key is over its limit: one chat turn before the fix (symptom), then after the fix one chat turn leads to health `exhausted`, a polite refusal and no further provider call; a job offer ends exhausted too.
### Out (explicitly deferred to which task)
- Raising or bypassing the key limit: never.
- The in-stream error code of the turn that meets the refusal (`docs/03` §8 contract): unchanged.
- The CLI's card generation and eval grader: unchanged.
- Task 27b (blocked on its own branch): untouched.
- Production: 28.
## Deliverables
- `packages/service/src/agent/provider-exhaustion.ts`, its use in `agent/loop.ts` and `job-offer/phases.ts`, tests, `docs/05` §2.4 and §9.3, `docs/06` §4.1 and §13, the spec item.
## Acceptance criteria
1. The new tests pass; every service test passes.
2. Live, after the fix: one chat turn against the exhausted R1 key, then health `budget: "exhausted"`, the next chat, session and job-offer requests `503 budget_exhausted` with `Retry-After`, and no provider call after the first; a job offer on a fresh process ends with health `exhausted` too, not with a plain `service_unavailable` and `ok`.
## Verification
```bash
pnpm --filter @askfolio/service test provider-exhaustion loop service-wiring abort-budget job-offer   # container
pnpm build                                                                     # container
pnpm install --frozen-lockfile && pnpm build                                     # on the host (its own node_modules)
docker compose -f deploy/docker-compose.yml up -d --build askfolio             # on the host
node scripts/dev/sse-client.mjs --url http://localhost:8787 --origin http://localhost:5173 --scope all --message "<question>"   # on the host, twice
curl -s http://localhost:8787/v1/health                                        # on the host
docker compose -f deploy/docker-compose.yml restart askfolio                   # on the host, then one job offer and health
docker compose -f deploy/docker-compose.yml logs --no-log-prefix askfolio | grep -E 'agent_turn_failed|chat_turn|job_offer_(failed|turn)'   # on the host
docker compose -f deploy/docker-compose.yml down                               # on the host
pnpm lint && pnpm typecheck && pnpm test                                       # container
```
## Notes for the implementer
- The review that found the problem recommends confirming the body from a recorded 403. The body names the key's hash in a URL: record it with the hash replaced.
## Execution notes
- Supervisor's decision: task 27b is `blocked` on its own branch, unmerged, only by the R1 key's daily limit. 27c is independent of 27b and runs meanwhile on its own branch `backlog/27c-provider-key-limit-403` from `dev`; the exhausted R1 key makes 27c's real 403 checkable live today. Task 28 depends on 27a, 27b and 27c.
