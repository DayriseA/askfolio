# 15 — Service: one turn-finish helper, shared route setup

**Status:** done
**Depends on:** 14
**Human required:** no
**Size:** M

Read `00-overview.md` first.

## Goal

The chat turn and the job-offer analysis end the same way and start the same way, with the code copied
between them. Share the two parts that are identical and risky to keep in step: the call that records the
turn with its fallback, and the setup of the two routes. Behaviour does not change.

## What is duplicated

- **The record of a turn.** `packages/service/src/chat/turn.ts` and `packages/service/src/job-offer/run.ts`
  both wrap `lease.finish` the same way: build the finish input, call it once, and on a failure log
  `turn_finish_failed` with whether it was called, re-send the ledger rows through `holder.recordSpend`
  when the input could not be built (logging `turn_spend_lost` if that fails too), and send
  `internal_error` if something had been delivered. This is the path that writes the spend.
- **Constants and small pieces around it.** `NOT_JUDGED` is declared in `src/chat/question-log.ts` and in
  `src/job-offer/run.ts`; `turnSpendRows` (`src/chat/persist.ts`) hard-codes the kind `agent`, so the job
  offer calls it with no agent call and maps its phase calls by hand; the deadline `AbortController` with
  its unref'd timer is built the same way in both.
- **The route setup.** `packages/service/src/routes/chat.ts` and `routes/job-offer.ts` build the same
  admission arguments (the seven limits, the budget, the reservation, the visitor's ceiling) and the same
  `usage` closure, then open the stream with the same arithmetic (flush delay, bound from the deadline and
  the grace) and the same `onExpire` and `onError`, which differ only by the event-name prefix.
- **Around the stream.** `openSseStream` (`src/sse/writer.ts`) takes an optional `bound`, which both routes
  always pass and `docs/06` section 4.7 makes mandatory; the branches for a missing bound serve one test.
- **A branch that cannot run.** For a job offer (no conversation), admission can refuse only
  `unauthorized`, `rate_limited` or `budget_exhausted`; the generic refusal fallback of
  `routes/job-offer.ts` after those cases is unreachable.

## Governing documents

- `docs/03-api-contract.md` sections 2, 7 and 8 (order of checks, refusals, event sequences)
- `docs/05-agent-runtime.md` sections 6, 8.2 and 8.5 (`finishTurn` exactly once, the `recordSpend`
  fallback), 9
- `docs/06-security-and-abuse.md` section 4.7 (bounded streams, slots)
- `AGENTS.md` rules 5 to 7, 9 and 12

## Scope

### In

- One helper for "finish the turn exactly once, with its fallback", used by the chat turn and the job-offer
  run. It takes what differs (how to build the finish input, the ledger rows, whether something was
  delivered) and returns the result of `finish` or the failure. The two event names of its logs stay.
- `NOT_JUDGED` declared once; `turnSpendRows` takes the kind of the model calls, so that the job offer
  stops mapping its rows by hand; one builder for the turn deadline.
- One function that builds the admission arguments and the `usage` closure for both routes, and one that
  opens the turn's stream (bound arithmetic, `onExpire`, `onError`), taking the event-name prefix.
- `bound` required in `openSseStream`; the test that omitted it passes one.
- The unreachable fallback of `routes/job-offer.ts` replaced by an exhaustive switch, as `routes/chat.ts`
  has.

### Out

- Everything else at the end of a turn stays in each path: the data of the question-log row, the turn's log
  line, the `error` and `done` events and their payloads, the observation after `done`. They differ enough,
  and a single function for all of it would need more parameters than it saves lines.
- The lease, the slots, the reservation: not retained (`00-overview.md`).
- The order of the pipeline's checks, the HTTP status of any refusal, any SSE payload.

## Acceptance criteria

1. `turn_finish_failed` and `turn_spend_lost` are each logged from one place in `chat/` and `job-offer/`
   (the unstreamed job-offer path of `routes/job-offer.ts` uses the same helper if it fits, or keeps its own
   and the execution notes say why).
2. `turns.finish` is still called exactly once per admitted turn on every path (delivered, failed, aborted,
   deadline, finish failure): the existing tests of `test/chat/` (`persistence`, `abort-budget`,
   `state-errors`) and of `test/job-offer/` pass without edit of their assertions.
3. When `finish` cannot be built or fails before being called, the ledger rows still reach `recordSpend`
   (rule 12), asserted by the existing tests.
4. Every event sequence of `docs/03` section 8.3 is unchanged for both endpoints.
5. A slot and a lease are still released on every path, including a stream that reaches its bound.
6. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- Keep the helper next to the existing shared turn pieces (`job-offer/run.ts` already imports several
  things from `chat/`); if that makes `chat/` the home of code that is not about chat, a small neutral
  module for the turn is acceptable. No new layer above the two paths.
- The three files changed for the record of a turn are the most sensitive of the service: one commit for
  that helper alone, reviewed on its own.

## Execution notes

- **Turn finish.** `finishTurnOnce(deps: { holder, logger }, input: { requestId, now, lease, spend, build })`
  in `src/chat/persist.ts` (next to `turnSpendRows` and `buildFinishTurnInput`; its header now says "the end
  of a turn"). It builds the rows (`spend()`), then the input (`build(rows)`), calls `lease.finish` once,
  and on a failure logs `turn_finish_failed` with `called`, records the rows alone with `recordSpend` when
  the input could not be built, logging `turn_spend_lost` if that fails. It returns `{ spend, finished,
  saved }` and never rejects. Used by `runChatTurn`, `runJobOffer` and the unstreamed path
  (`finishUnstreamed` of `routes/job-offer.ts`, with no rows).
- **Kept in each path, on purpose:** the `error internal_error` sent when the finish failed after a
  delivery is three lines after the helper call in `chat/turn.ts` and `job-offer/run.ts`, not in the helper:
  the helper then needs no writer, which is what lets the unstreamed path use it. Each route keeps its own
  question-log row, finish input, log line, `done` and (chat) observation, as the task's Out says.
- `NOT_JUDGED` exported from `src/chat/question-log.ts`, imported by `job-offer/run.ts`.
  `turnSpendRows` takes `kind: "agent" | "job_offer"`; its `agentCalls` became `modelCalls` (no test or
  document named it). `startTurnDeadline(ms)` in `src/chat/turn.ts` builds the deadline; `TurnDeadlineError`
  is no longer exported (its only importer was the job offer's copy of that code).
- **Route setup.** `src/routes/turn.ts`: `admitRouteTurn(state, config, request)` (the `turns.admit`
  arguments and the `usage` closure) and `openTurnStream(c, turn, run)` (bound arithmetic, `onExpire`,
  `onError`, taking the turn kind as the event-name prefix). `ChatRouteOptions` and `JobOfferRouteOptions`
  extend its `TurnStreamOptions`. The release of the lease and the slots stays in each route's `finally`.
- `bound` is required in `openSseStream`; the test of `test/chat/sources-writer.test.ts` that omitted it
  passes `{ ms: 10_000, onExpire: () => undefined }` (no expectation changed).
- The generic refusal of `routes/job-offer.ts` is an exhaustive switch; the three refusals of a named
  conversation (`invalid_request`, `not_found`, `conversation_limit`), which `sessionRefusal` of
  `packages/state/src/rules/admission.ts` cannot return with `conversationId: null`, throw.
- **Small differences, none reachable in practice:** the `turn_spend_lost` line of a job offer now reads
  "the turn's ledger rows could not be recorded" (was "the analysis's ..."), event unchanged; the
  unstreamed path logs `called: false` instead of `called: true` when its finish input cannot be built (a
  parse failure of constant fields); the unreachable conversation refusals of a job offer would give a `500`
  instead of their own code.
- **Commit split:** the helper commit is `chat/persist.ts`, `chat/question-log.ts`, `chat/turn.ts`,
  `job-offer/run.ts` and the `finishUnstreamed` hunk of `routes/job-offer.ts`; the rest of that file,
  `routes/chat.ts`, `routes/turn.ts`, `sse/writer.ts` and the test go in a second commit.
- Follow-ups: none.

