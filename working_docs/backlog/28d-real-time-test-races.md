# 28d — Real-time races in other service tests
**Status:** done
**Depends on:** 28c
**Human required:** no
**Size:** S
## Goal
Task 28c made the "hard stream bound" tests deterministic. Its load runs (three full service suites in parallel with 16 CPU burners on 16 cores, six runs) showed two other service test groups that depend on wall-clock scheduling:
- `packages/service/test/chat/abort-budget.test.ts` > "turn deadline" > "never lets the stream outlive the deadline plus its margin": 3 failures in 6 runs, each after about 200 ms, not a timeout. It has the race 28c removed from `review.test.ts`: a real 50 ms turn deadline that can pass before the turn reaches `progress:verifying`, so the event shape differs.
- `packages/service/test/job-offer/pdf-worker.test.ts` ("fork arguments", "text extraction"): 5 s timeouts in 5 of 6 runs under that load. Each forks a real child process; only the most extreme load was seen to fail, never a plain `pnpm test`.
After this task the deadline test no longer depends on scheduling, and the PDF worker tests either have an explicit timeout that fits real forks or are shown to need nothing.
## Governing documents
- `docs/06-security-and-abuse.md` §4.7 (bounded streams), §13 (PDF worker tests)
- `docs/09-job-offer-analysis.md` (PDF worker)
- `AGENTS.md` "Tests"
- Task 28c (the technique: fake timers stepped by the test, a guard that fails fast)
## Scope
### In
- `abort-budget.test.ts` "never lets the stream outlive the deadline plus its margin": fake timers (or a controllable clock), as in 28c.
- `pdf-worker.test.ts`: find out what takes more than 5 s under load (fork and module load of the child); an explicit timeout or a cheaper setup, without weakening what the tests check.
- A load run like 28c's, recorded.
### Out (explicitly deferred to which task)
- Production code changes: none expected; a real defect found becomes its own task.
## Deliverables
- The two test files, execution notes with the load-run results.
## Acceptance criteria
1. The deadline test passes 50 times under CPU load in the container.
2. The PDF worker tests pass under the load of 28c's suite runs, or the remaining limit is recorded.
3. Baseline lint, typecheck, test and build pass.
## Verification
```bash
pnpm --filter @askfolio/service test abort-budget pdf-worker   # container
pnpm lint && pnpm typecheck && pnpm test && pnpm build         # container
```
## Execution notes
### Diagnosis
- Load harness (container, 16 CPUs): N `while :; do :; done` burners, then `seq 1 RUNS | xargs -P PAR` running `vitest run <files> --reporter=verbose` under `timeout`, counting non-zero exits and listing `×` lines and the slowest tests. "Stress" means 28c's load: the whole service suite 6 times, 3 in parallel, 16 burners.
- `abort-budget.test.ts` > "never lets the stream outlive the deadline plus its margin": test only. Two races, both on real timers with tiny test margins (deadline 50 ms, bound `deadline + grace - flush` = 80 ms, abort at 100 ms):
  - The deadline passes before the turn reaches `verifying`. Under stress, 2 failures `expected [ 'error', 'done' ] to deeply equal [ 'progress:writing', …(3) ]`: the deadline even passed before the model's answer. Then the turn does what it should: `error service_unavailable`, then `done`.
  - The bound passes before the deadline. Seen once in 24 runs of the file (8 in parallel, 32 burners): the question-log row was `client_abort`, not `error`. The bound timer is armed when the stream opens and the deadline a few steps later, in `runChatTurn`. A preempted process can let 30 ms pass between them. The bound then ends the stream cleanly (its `error` and `done` reach a client that reads, so the writer is not aborted), the test releases the judge before the deadline, and `turnFinish` sees no deadline and no abort. A fake-timer probe (grace 0, so the bound passes first) reproduced `client_abort`. With grace 50 and the first write taken 31 to 40 fake ms late it stayed `error`: the deadline does not wait for the client.
  - Not a production defect. With the real constants the bound passes `SSE_STREAM_GRACE_MS - SSE_ABORT_FLUSH_MS` = 9 s after the deadline, and both are armed within the same few microtask steps after the headers. An inversion would need the event loop stalled for 9 s at that point. Latent only: if the grace margin ever became small, `timedOut` in `turnFinish` (and in `job-offer/run.ts`) should also count a writer the bound finished. No follow-up opened.
- `pdf-worker.test.ts`: test only, real child processes.
  - Measured in the container: a child with the production flags starts and exits in about 45 ms idle (130 to 170 ms with 32 burners). One extraction of `offer.pdf` takes 240 to 310 ms idle (630 to 930 ms with 32 burners). The cost is Node compiling about 3.5 MB of pdf.js (`pdf.mjs` and `pdf.worker.mjs`) in every fresh child, which the design requires (one child per document, no compile cache: the child cannot write).
  - Under stress, a test of two or three extractions took up to 9.6 s, past Vitest's 5 s default. That is the "fork arguments" and "text extraction" timeouts of 28c: in the stress run before the fix, every one of the 6 runs failed, 6 pdf-worker timeouts in run 1 alone.
  - Each extraction is bounded by the code itself: its `SIGKILL` at `timeoutMs` (10 s in these tests, as in production). No hang was seen: every slow test finished, just later.
  - Found on the way, "reports a child that runs out of heap as a crash": 4 s idle, 29 s under stress, 52 s and then 106 s with 8 and 12 runs of the file in parallel (32 burners). Its child timer was 60 s, so it was close to failing on a `timeout` outcome. The cause is the development host, not the code. `--trace-gc` shows V8 reaching the 32 MiB ceiling about 0.2 s after the request. But SIGABRT dumps core, and the WSL 2 kernel's `core_pattern` (`|/wsl-capture-crash %t %E %p %s`) pipes the dump to the Windows host even with `ulimit -c 0`. The kernel reaps the child only after that: `node -e "process.abort()"` takes about 9.7 s under load, against 60 ms for `SIGKILL`. A limit of 1 makes the kernel skip piped dumps (see the review below).
### What was done
- `test/chat/abort-budget.test.ts`, "never lets the stream outlive the deadline plus its margin":
  - Fake `setTimeout`/`setInterval` stepped by the test, as in 28c, and an `afterEach` that restores real timers.
  - The fake clock moves 1 ms at a time until the judge is called (the scripted model streams behind 0 ms timers). A guard fails at once if the stream ended first or the deadline came first.
  - Then the checks: at 79 ms the stream is still open with only `progress:writing` and `progress:verifying` (the deadline has passed, but the judge ignores the abort); at 80 ms it has ended with `error service_unavailable` and `done { status: "error" }`.
  - After that, as before, releasing the judge finishes the turn with `finish = 'error'`, unsaved.
  - The wall-clock check (`< 2000 ms`) is gone: the fake clock gives the exact bound.
- `test/job-offer/pdf-worker.test.ts`:
  - `forks(count, timeoutMs)` gives `count × timeoutMs + 5 s` as Vitest options. Applied per describe: "fork arguments" `forks(2)`, "text extraction" `forks(3)`, "hostile documents and failing children" `forks(2)`. Tests with their own timeouts keep them.
  - Since each extraction ends by its own `SIGKILL`, the test's timeout never fires before the code under test decides. A fork slower than 10 s would fail on its `timeout` outcome, which names the cause.
  - The heap test keeps its 60 s child and 70 s test timeouts. Its slowness is removed at the source (review below).
  - What the tests check is unchanged: same fixtures, same flags, same assertions.
- New task 28e (`todo`) for the other timeouts the stress run showed (see Follow-ups).
- No production code change, no contract change, no paid call, `docs/` unchanged.
### Verification
- `vitest run test/chat/abort-budget.test.ts test/job-offer/pdf-worker.test.ts`: 29 passed; service typecheck and Biome clean.
- `abort-budget.test.ts`:
  - Before the fix, 32 burners, 8 in parallel: 1 failure in 24 runs (`client_abort`), then 0 in 32.
  - After the fix, 32 burners, 8 in parallel: 50 runs, 0 failures. The deadline test took at most 264 ms.
- `pdf-worker.test.ts`:
  - After the fix, 32 burners, 12 in parallel: 32 runs, 0 failures. Slowest: the heap test 106 s, the three-extraction test 5.8 s (a failure before the fix), the two-extraction tests 4.5 to 4.6 s.
  - Before the fix, 8 in parallel: 16 runs, 0 failures, but the three-extraction test was already at 4.4 s and the heap test at 52 s.
- Stress (6 full service suites, 3 in parallel, 16 burners):
  - Before the fix: 6 of 6 runs failed, with 36 test timeouts and 2 abort-budget assertion failures.
  - After the fix: no failure in `abort-budget` or `pdf-worker`. Slowest pdf-worker tests: 9.6 s (three extractions, `forks(3)` = 35 s) and the heap test 25.6 s.
  - 5 of 6 runs still failed, on 6 timeouts in other files (task 28e).
- `pnpm --filter @askfolio/service test abort-budget pdf-worker` (container): 2 files, 29 tests passed.
- Baseline twice in the container (`pnpm lint && pnpm typecheck && pnpm test && pnpm build`): both pass. Tests: shared 279, state 273, widget 219, cli 555, service 815, all passed both times.
### Follow-ups
- Task 28e (new, `todo`), deferred until after the planned card work (tasks 29 to 35): it is stress-only and carries no production risk. Under stress, three other groups still hit the 5 s default. They are `job-offer/route.test.ts` "rule 9" (a real PDF worker through the route, 5 of 6 runs after the fix), `tools/resolve.test.ts` "planted symbolic links" (real ripgrep, 1 of 6) and `tools/tools.test.ts` "no write to the snapshot" (at least 4 of 6 before, none after). They are outside this task's two files.
- Latent, not opened: `turnFinish`'s `timedOut` relies on the deadline firing before the stream bound (see Diagnosis). That holds by 9 s with the production constants.
### Review
The independent review approved with one minor and one nit, both fixed in one commit:
- Minor: the heap test's 240 s timeout covered a host artefact, the piped core dump. Now:
  - `deploy/dev/compose.yml` sets `ulimits: { core: 1 }` on `dev`. The kernel ignores 0 for a piped `core_pattern` but skips the dump at 1.
  - The heap test is back to its 60 s / 70 s timeouts.
  - In a fresh container: `process.abort()` exits in 25 ms instead of 3.7 to 9.7 s. `heap.mjs` under the production flags ends in 230 ms, still `SIGABRT` with V8's "JavaScript heap out of memory". The test reports it as `crash`, in 255 ms (4 s before).
  - Decision, recorded in `docs/06` §7: the local stack (`deploy/docker-compose.yml`) gets the same limit. It runs on the same kind of host, and a crashed PDF worker's dump would hold the document and its text (rule 9).
  - Fly is unchanged: `fly.toml` has no such setting and the image runs `node` without a shell. The guest's core settings were not checked, and the worker's `SIGKILL` timer still bounds the request.
- Nit: task 28e is marked deferred until after tasks 29 to 35 (stress-only, no production risk), in the Follow-ups above and in its README row.
- After the fixes, in the container: `pdf-worker.test.ts` 18 passed; the baseline passed once.
