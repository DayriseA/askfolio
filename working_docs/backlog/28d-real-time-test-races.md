# 28d — Real-time races in other service tests
**Status:** todo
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
