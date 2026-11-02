# 28c — The "hard stream bound" test flake
**Status:** done
**Depends on:** 28
**Human required:** no
**Size:** S
## Goal
The service test `packages/service/test/chat/review.test.ts` > "hard stream bound" passes alone in about 0.3 s but fails intermittently under the full workspace `pnpm test`: it hit its 5 s timeout in task 20, task 27b gave the describe an explicit 30 s timeout ("needs real time"), and task 28's review saw it hit even the 30 s timeout once. A test that sometimes needs more than 30 s when it normally needs 0.3 s may hide a real hang in the hard stream bound (task 20: `chat/turn.ts`, `sse/writer.ts`; the final events get `SSE_ABORT_FLUSH_MS`, then the response is aborted; the socket gets an idle timeout). After this task the cause is diagnosed and recorded, a real hang (if any) is fixed with a deterministic test of its path, and the tests no longer depend on wall-clock scheduling: they pass every time under load.
## Governing documents
- `docs/06-security-and-abuse.md` §4.7 (bounded streams, abort on disconnect, concurrency slots)
- `docs/03-api-contract.md` §5 (a turn is saved only when its `message` was fully sent), §8.1 (SSE transport), §8.3 (deadline)
- `docs/05-agent-runtime.md` §8.1 (question-log `finish`)
- `00-spec-feedback.md` S27, S82 (h)
- `AGENTS.md` "Tests"
- Task 20 (the stream bound and its review), task 27b review item (4) (the 30 s timeout)
## Scope
### In
- Diagnose first: read the tests and the code under test; reproduce under load (the service suite or the test file run repeatedly in parallel with CPU burners in the container) and record how often it fails; decide whether the production code can hang (a timer never armed or cleared too early, a promise never settled when the sink never drains, the abort racing `end()`, unref'd timers, a socket timeout depending on real time) or whether only the test depends on real-time scheduling.
- If the production code can hang: fix it and add a deterministic test of that path.
- Make the "hard stream bound" tests deterministic (fake timers, or a controllable clock and sink) so they never depend on wall-clock scheduling; a part that needs a real socket is isolated and explicitly bounded.
- Record the diagnosis in Execution notes.
### Out (explicitly deferred to which task)
- Other flaky tests, if any are seen: recorded as follow-ups, not fixed here.
- Contract changes (API, SSE events, limits, configuration): none.
- Paid model calls: none.
## Deliverables
- The fixed tests in `packages/service/test/chat/review.test.ts` (and any new test file of the production path), the production fix if one is needed, execution notes with the diagnosis and the load-run results.
## Acceptance criteria
1. The diagnosis (real hang or test-only, with the evidence of the reproduction) is in Execution notes.
2. A real hang found in the production code is fixed and has a deterministic test.
3. The "hard stream bound" tests pass 50 times in a row under CPU load in the container, 0 failures.
4. Baseline lint, typecheck, test and build pass twice in the container.
## Verification
```bash
pnpm --filter @askfolio/service test review sources-writer stream-bound   # container
# container: 50 runs of the fixed test file, several in parallel, with CPU burners (script in Execution notes)
pnpm lint && pnpm typecheck && pnpm test && pnpm build                    # container, twice
```
## Execution notes
### Diagnosis
- Reproduction (container, 16 CPUs): `vitest run test/chat/review.test.ts --reporter=verbose` 24 times, 8 at a time, with 32 busy-loop CPU burners. 6 of 24 runs failed, then 7 of 24 in a second batch: always "does not save a turn whose message lands after the bound's error and done", always the 30 s timeout. The other three "hard stream bound" tests never failed (48 runs; at most 134 ms).
- Cause of the flake (test only): that test ran the turn with a real 30 ms deadline and then waited for the sink to see `message`. Under load the deadline passed first. The turn then did what it should: no `message`, `error service_unavailable`, `done`. But the test's `await arrived` waited for a `message` that never came, so it hung until the test timeout, whatever its value. A probe that raced `arrived` against the end of the turn confirmed it: the turn ended after 33 ms with only `error` and `done` written. Raising the timeout to 30 s (task 27b) could not help. The 27b note blames "the slot test". The reproduction showed only this test failing.
- The production hazards listed in the task, checked one by one:
  - The bound timer is armed synchronously when the stream opens and cleared only after `end()`. The turn deadline is cleared in the turn's `finally`.
  - `unref` only affects whether the process stays alive, never whether a timer fires.
  - A sink that never drains is settled by the abort. Hono's `stream.abort()` cancels the TransformStream's readable side, and Node 26 then rejects the write blocked on backpressure; the "frees the slot" test proves it on Hono's real streams.
  - The two `end()` calls (the bound's and the stream's `finally`) can race. Both are idempotent, each has its own flush timer, `abort()` is idempotent and `close()` is skipped once aborted.
  - The slot and the lease are always released.
- Real defect found (production, `sse/writer.ts`): the socket idle timeout was removed too early. A client that stops reading leaves the writes blocked; the bound aborts the response at `ms + flushMs`, and the stream's `finally` then removes the idle timeout. That timeout was also `ms + flushMs`, counted from the socket's last activity, so it could not fire before it was removed. @hono/node-server then waits for `drain` forever, and the socket stays open for as long as the client keeps the connection: the response outlives the bound of `docs/06` §4.7 at the socket level. A real-socket probe (Node server, a client that sends the request and never reads, bound 300 ms, flush 50 ms) showed it. Before the fix, the turn ended at 360 ms and the server socket was still open after 2 s. After the fix, it closed at 362 ms. The same early removal also applied when a stream ended normally while the socket still held unsent bytes for a client that stopped reading. This was found by reading the code, not reproduced.
### What was done
- `sse/writer.ts`:
  - `SseWriter.abortedByService`.
  - `openSseStream` destroys the socket at once when the service aborts the response, through the writer's signal.
  - With the new `response` option (the Node `ServerResponse`, `c.env.outgoing`), the idle timeout is released only once the response finished (`finish` or `close`). Then only its listener is removed, because Node has set the socket's keep-alive timeout by then.
  - Without a response, the timeout is removed at the end as before.
  - `SseSocket` gains `off`; new `SseResponse` type. Header comment updated.
- `routes/chat.ts` and `routes/job-offer.ts` pass `response: c.env?.outgoing ?? null`.
- Keep-alive is unchanged: the probe of a normal response on a keep-alive connection (`keepAliveTimeout` 500 ms) closed the socket at about 1.5 s both before and after the fix, which is Node's keep-alive timeout plus its 1 s buffer.
- `test/chat/review.test.ts`, "hard stream bound":
  - No more real time: the 30 s describe timeout and the long waits are gone, and every test uses fake `setTimeout`/`setInterval` stepped by the test.
  - "The writer aborts": no abort at 19 ms, abort at 20 ms.
  - "Frees the slot": the slot is still held and no question-log row exists at 89 ms; both are released after 90 ms (bound 70 ms plus flush 20 ms).
  - "Does not save a turn": deadline 10 s, and the fake clock is stepped 1 ms at a time (the scripted model streams behind 0 ms timers) until `message` is written. A guard fails at once if the turn ends first. Then the deadline is passed, as before.
  - Three new deterministic tests of the fixed path, with a fake socket and response: the bound destroys the socket of a response nobody reads, exactly at `ms + flushMs`; the idle timeout stays until the response's `finish`, then only its listener goes; without a response it is removed at the end.
  - The first two new tests fail on the old `writer.ts`, and the third passes on both.
- No paid call, no contract change, `docs/` unchanged. The fix makes the code meet `docs/06` §4.7 as written.
### Verification
- `vitest run test/chat/review.test.ts test/chat/sources-writer.test.ts`: 14 tests passed; service typecheck and Biome clean.
- Load, after the fix: the same harness, 50 runs of `test/chat/review.test.ts`, 8 in parallel, 32 CPU burners: 0 failures. Script: a bash loop starting N `while :; do :; done` burners, then `seq 1 RUNS | xargs -P PAR` running `vitest run <file> --reporter=verbose` under `timeout 120`, then counting non-zero exit codes and listing `×` lines.
- Stress, after the fix: the whole service suite 6 times, 3 in parallel, 16 burners. "Hard stream bound" passed every time, slowest 170 ms. Under that extreme load, other tests failed; see Follow-ups.
- Baseline twice in the container (`pnpm lint && pnpm typecheck && pnpm test && pnpm build`): both pass; tests shared 279, state 273, widget 219, cli 554, service 813 (3 new), all passed both times.
### Follow-ups
- Task 28d (new, `todo`). Under the stress run, `chat/abort-budget.test.ts` > "never lets the stream outlive the deadline plus its margin" failed 3 of 6 times. It has the same race: a real 50 ms deadline against the turn reaching `verifying`. `job-offer/pdf-worker.test.ts` (real child forks) hit 5 s timeouts in 5 of 6 runs. Neither is a hard-stream-bound test, so both stay out of scope here.
### Review
The independent review approved with one minor, fixed in one commit. In `releaseIdleTimeout`, a response that had already emitted `close` before the stream's `finally` ran (the client dropped mid-stream) left the `once("finish"/"close")` listeners waiting forever, and `onIdle` stayed on the destroyed socket. `SseResponse` now has `destroyed`, and a response that has finished or is destroyed releases the listener at once. New test: the response is destroyed before the end, so the listener is removed and nothing waits. The review's scratch files (`dist/probe-28c.mjs`, `writer-old.ts`, `test/chat/review-old.test.ts`) were not present. After the fix, in the container: service Biome and typecheck clean, service tests 814 passed (1 new).
