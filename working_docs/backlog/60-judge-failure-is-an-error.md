# 60 — A judge failure ends the turn with an error
**Status:** done
**Depends on:** 59
**Human required:** yes (the owner's decision of 2026-12-01, D28; no paid run; no production push, see task 43)
**Size:** S
## Goal
When the judge cannot give a verdict on an answer about a private project, the visitor reads "I can't share that answer: it would reveal source code from a private project." That is false: the answer was not judged. D28: such a turn ends as a failed turn, with the error the service already has for it, and the visitor can ask again. The fixed refusal keeps the case it describes, rewrites exhausted.
## Governing documents
- D28, D6, D11; `AGENTS.md` rules 5, 6, 7 and 9
- `docs/02-architecture.md` section 8; `docs/03-api-contract.md` sections 4 (errors) and 8.3 (ordering); `docs/05-agent-runtime.md` sections 5.3, 5.5, 5.6 and 6; `docs/09-job-offer-analysis.md` section 4.5; `docs/06-security-and-abuse.md`; `docs/08-widget.md` section 7 and `docs/14-headless-client.md` (what a visitor sees)
## Scope
### In
- Chat and job-offer turns: when the validation cannot conclude (a judge call fails after its retry, the judge is not configured, the model call of a rewrite fails), the stream ends with `error` (`service_unavailable`) then `done` (`error`); no `message`, no `result`, no `sources`; nothing saved to the conversation.
- The fixed refusal is sent only when the rewrites are exhausted and the last candidate was still rejected.
- Unchanged: the judge client's retry (once, 500 ms, on 429, 5xx and connection errors; no retry of a timed-out attempt), what is judged, the threshold, the rewrite loop, the logs' shape, the spend recorded for the calls made, the state store.
- The document of the case where a call fails in the same round as another call's rejection: the rejection wins and the candidate is rewritten (D28), which is what the code does and not what `docs/05` section 5.3 says.
- The documents listed above, and the widget's and the headless client's behaviour on that error checked and stated (a Retry, not a disabled widget).
### Out (explicitly deferred to which task)
- Renaming the question log's value `error_refused`: a state-store change for a name.
- The production push: carried by task 43.
## Deliverables
- The change, its tests and documents; execution notes.
## Acceptance criteria
1. With a mock judge that fails, a chat turn and a job-offer turn each end with `error` (`service_unavailable`) and `done` (`error`), with no `message`, `result` or `sources`, and nothing saved; the same when a rewrite's model call fails.
2. With a mock judge that rejects every candidate, the turn still ends with the fixed refusal, as before.
3. With a round in which one call fails and another rejects, the candidate is rewritten; a test pins it.
4. The spend of the model and judge calls made before the failure is recorded as before, and the question log's row is what it was but for what was delivered.
5. No unchecked text reaches the stream in any of these cases.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
## Notes for the implementer
- The chat route already ends a failed turn this way when the model fails (`packages/service/src/chat/turn.ts`): use that path, do not build a second one.
- No real provider in tests. No paid run is needed: the behaviour is entirely testable with a mock judge.
## Execution notes
**2026-12-01, supervised loop** (implementer Claude Opus 5.5, effort high, two passes; reviewer Codex `gpt-6.2-astra`, reasoning effort high, two passes; pass 1 scored incomplete: with no judge configured, a candidate stopped by the pre-check still drew paid rewrites and ended in a saved refusal; about 25 minutes).

- The validation layer's outcome (internal) may now hold no text: `text: null` with `failed: true` when no verdict could be reached (a judge call failed after its retry with no rejection in the round, no judge configured, a rewrite's model call failed or returned nothing), and `text: null` with `aborted: true` on an abort, as before. The fixed refusal is returned in one place: rewrites exhausted, last candidate rejected.
- Chat: the route takes the path it already had for a failed model call (`error` `service_unavailable`, then `done` with status `error`; no `message`, no `sources`, nothing saved). Job offer: `validateReport` returns a report, a refusal or nothing, and nothing ends the stream through the flow's existing failure path.
- With no judge configured the layer fails before any rewrite is asked for, whatever the pre-check found. Not reachable in production, where a snapshot with a private project is not served without the judge's key.
- The mixed round is unchanged in code (a rejection wins over a failure of the same round) and pinned by a test; `docs/05` section 5.3 now says so.
- What the visitor sees, checked in the code and already pinned by tests: the widget's `error` state, "Something went wrong. Please try again." with a Retry that puts the question back; the headless client returns a stream failure and its reference example puts the question back. No widget code changed. In scope `all`, text streamed before the turn read a private file stays on screen and is not a saved answer; the documents of the client and of the API now say so.
- The question log's row for such a turn: `judge_verdict` `error_refused` as before, `answer_chars` 0 and `finish` `error`. The monitoring query of `docs/06` filters on `finish = 'error'`.
- Spend: the ledger rows of the calls made are recorded as before; a visitor who asks again spends a turn of their quota and of the budget, which bound it.
- Documents: `docs/02` section 8, `docs/03` sections 4 and 8.3, `docs/05` sections 2.4, 5.3, 5.5, 5.6 and 6, `docs/06`, `docs/08`, `docs/09` section 4.5, `docs/10`, `docs/11`, `docs/14`; the status lines of D6, D11 and D14 name D28 (and D27 for D6 and D11, which lacked it).
- No paid run: the behaviour is tested with a mock judge.
- Validation (dev container, exit 0): shared 361, state 273, widget 416, cli 887, service 896.

**Not pushed to production**: carried by task 43, whose file says so.
