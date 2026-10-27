# 27c — The provider's key-limit refusal is a 403
**Status:** done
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

### What was done
- Real refusal captured first (host, one direct call to the R1 endpoint with a one-token request, the key read from `.env` and never printed): `403 Forbidden`, `Content-Type: application/json`, body `{"error":{"message":"Key limit exceeded (daily limit). Manage it using https://openrouter.ai/workspaces/default/keys/<key hash> $3.02 of $3.00 used; resets 2026-10-28T00:00:00.000Z.","code":403,"metadata":{"limit_source":"openrouter_key_limit","remedy_hint":"…","scope":"key_limit","limit_usd":3,"spend_usd":3.017490612,"resets_at":"2026-10-28T00:00:00.000Z"}}}`. The URL names the key's hash, replaced here and in the fixtures.
- Before the fix (compose stack from this branch at `10827c0`, memory store): two chat turns each ended `error service_unavailable` (`agent_turn_failed` kind `provider`, each a provider call), one job offer `job_offer_failed` failure `provider`, and health stayed `budget: "ok"` throughout.
- `packages/service/src/agent/provider-exhaustion.ts` (new): `isProviderExhausted` replaces `isProvider402` (removed from `agent/loop.ts`): true for an `APICallError` with status 402, or status 403 whose JSON body has `error.metadata.limit_source === "openrouter_key_limit"` or whose message (the body's `error.message` or the error's own) starts with "Key limit exceeded", in the error, a `RetryError`'s errors or a `cause` chain. Used by the tool loop (`fail`, and `isFinalError` so the step is not retried) and by `runPhaseCall` (phases A and C). Comments updated in `events.ts`, `budget-mirror.ts`, `job-offer/run.ts`.
- Tests (mock model and a fake endpoint only): `test/agent/provider-exhaustion.test.ts` (the matcher: 402 with any body, the recorded 403, each marker alone, nine generic 403s, the marker on other statuses, look-alikes, an oversized body, `RetryError` and `cause`; then a chat turn through the real OpenAI-compatible provider against an endpoint answering the recorded 403, a 402, and a moderation 403), `loop.test.ts` (key-limit 403 and generic 403), `service-wiring.test.ts` (health of the started service), `chat/abort-budget.test.ts` (key-limit 403: `service_unavailable`, then `503 budget_exhausted` with `Retry-After`, health `exhausted`, one model call, no second question-log row, the next UTC day calls the provider again; generic 403: health `ok`, the next turn answers), `job-offer/route.test.ts` (key-limit 403 in phase A, B and C: health `exhausted`, the next offer `503 budget_exhausted` without a model call; generic 403: health `ok`, the next offer passes `JobOfferReport`). The job-offer test harness now wires the engine's `onProviderExhausted` as `service.ts` does; it did not before, so a phase A or C exhaustion was untested.
- Docs: `docs/05` §2.4 and §9.3, `docs/06` §4.1 and §13, each with a "Decision (this document):"; new S94 with (a) to (g); the S counts line of `00-spec-feedback.md` updated (it still named S89 as the last open item).

### Decisions and feedback items
- S94 defaults applied: (a) 402 unchanged plus the key-limit 403, on every path; (b) the marker is the body's `limit_source` or a message starting "Key limit exceeded", nothing else; (c) any other 403 stays a provider error, without the flag; (d) the flag clears at the next 00:00 UTC (or a restart), as `docs/05` §9.3 already said for a 402; no probe, `resets_at` not read; (e) the turn that meets the refusal still ends `error service_unavailable` (the `docs/03` §8 in-stream codes), every later request is refused with `budget_exhausted`; (f) CLI unchanged; (g) `docs/10` unchanged (no variable or limit changes, its key row already asks for a daily limit). S76 (a), (b), S80 (a), (h), S82 (b), (g) respected.
- Spec item numbered S94, not S93: task 27b's branch already uses S93.

### Deviations
- None. The key limit was neither raised nor bypassed; nothing touched production or task 27b's branch.

### Verification
- Container: `pnpm --filter @askfolio/service test provider-exhaustion loop service-wiring abort-budget job-offer` 10 files, 128 tests passed; baseline lint (biome, dependency check), typecheck, test (shared 279, state 273, widget 197, cli 552, service 789, 20 new) and build: all pass. Docs checked: no raw control byte.
- Host, after `pnpm install --frozen-lockfile && pnpm build`, `docker compose -f deploy/docker-compose.yml up -d --build askfolio` (R1 and R2 from `.env`, R3 test keys, memory store), with the R1 key over its daily limit:
  - chat: the first turn ended `error service_unavailable` (`agent_turn_failed` kind `provider_exhausted`), health then `budget: "exhausted"`; two more `sse-client` runs got `503 budget_exhausted` at session creation, `curl` `POST /v1/sessions` `503 budget_exhausted` with `Retry-After: 61600` (to 00:00 UTC), and a job offer `503 budget_exhausted`; one provider call in all.
  - one session across turns (after a restart): turn 1 `error service_unavailable`, turns 2 and 3 `503 budget_exhausted` with `Retry-After`, health `exhausted` after each; one `agent_turn_failed` for the three turns.
  - job offer on a fresh process (after a restart, health `ok`): `progress exploring`, `error service_unavailable`, `done` (`job_offer_failed` phase `requirements`, failure `provider`), then health `exhausted`; a PDF offer next got `503 budget_exhausted`.
  - `docker compose down`; no container or background process left running.

### Follow-ups
- `job_offer_failed` logs `failure: "provider"` for exhaustion and for any other provider error alike (the chat loop logs `kind: "provider_exhausted"`); health tells them apart. Not changed here (log shape of S83 (k), touched by task 27b).
- Merging after 27b: `00-spec-feedback.md`'s counts line and the README's 27b and 27c rows will conflict; keep both items (S93 and S94).

### Review
The independent review approved with one minor, fixed in one commit: `runRewrite` (`validation/rewrite.ts`) did not check exhaustion, so a 402 or key-limit 403 first met on a chat rewrite gave the refusal with health `ok`, and the next turn called the provider again. `ValidationDeps.onProviderExhausted` (wired in `service.ts` and in the chat test engine) is now called from the rewrite's catch on exhaustion; tests in `chat/abort-budget.test.ts`: a key-limit 403 and a 402 on a rewrite give the refusal, health `exhausted`, the next turn `503 budget_exhausted` without a model call; a moderation 403 on a rewrite keeps health `ok`. `docs/05` §2.4 now lists the call sites; S94 (a) updated. The nit (`job_offer_failed` logs `failure: "provider"` for exhaustion) stays deferred, as in Follow-ups. After the fix: baseline lint, typecheck, test and build in the container pass (shared 279, state 273, widget 197, cli 552, service 792, 3 new).
