# D28 — A judge failure ends the turn with an error, not with the private-code refusal

- **Status:** accepted
- **Date:** 2026-12-01
- **Amends:** D11 (what a visitor receives when the judge fails), D6 (the rewrite loop's end)

## Context

For a private project, an answer is delivered only after the validation layer passed it (D6, D11). When the judge cannot give a verdict, the layer fails closed: nothing unchecked is sent. What it sends instead, since D11, is the fixed refusal, "I can't share that answer: it would reveal source code from a private project." That sentence is false in this case. The answer was not judged at all, it may hold no code, and the visitor is not told that asking again may work.

The owner's judgement, 2026-12-01: a failure or a timeout may be a passing incident or a longer outage; the usual handling is one more attempt after a short wait, then an error. A rewrite must not be asked for when the judge is unavailable, since it could not be validated either.

Most of this already holds. The judge client retries once, after 500 ms, on HTTP 429, on a server error and on a connection error. A failed judge call ends the validation without a rewrite. What does not hold is the message.

Rejected alternatives:

- **Retrying a timed-out call.** The timeout is 10 seconds per call. A second attempt would keep the visitor waiting up to 20 seconds before telling them that it did not work.
- **A second fixed sentence, delivered as an answer.** A sentence saved in the conversation as if it were the assistant's answer, when the turn produced none. The service already has a way to end a turn that failed.

## Decision

- **A turn whose validation cannot conclude ends as a failed turn.** When a judge call fails after its retry, when the judge is not configured, or when the model call of a rewrite fails, the stream ends with the error `service_unavailable` and `done` with the status `error`. No `message`, no `result`, no sources, and nothing is saved to the conversation. The same for a job-offer analysis.
- **Fail closed, unchanged.** Nothing that was not judged below the threshold reaches the visitor (rules 5, 6 and 7 of `AGENTS.md`).
- **The fixed refusal keeps the one case it describes**: the rewrites are exhausted and the last candidate was still rejected.
- **Retries are unchanged**: one, after 500 ms, on 429, on a server error and on a connection error; a timed-out attempt is not retried.
- **A rejection wins over a failure of the same round.** When one call of a round fails and another rejects, the candidate is rewritten: the judge has just answered, so it is not down, and the rewrite is likely to be judged. A failure with no rejection ends the turn with the error.

## Consequences

### Positive

- The visitor is told what happened and can ask again.
- The refusal means one thing.

### Negative

- A visitor who asks again spends another turn of their quota and of the budget.
- The question log keeps the value `error_refused` for these turns; its name describes what used to be sent.

### Follow-ups

- `docs/02-architecture.md` section 8 (the rewrite loop); `docs/03-api-contract.md` section 8.3; `docs/05-agent-runtime.md` sections 5.3, 5.5 and 5.6; `docs/09-job-offer-analysis.md` section 4.5; `docs/06-security-and-abuse.md` (the monitoring query on judge failures).
