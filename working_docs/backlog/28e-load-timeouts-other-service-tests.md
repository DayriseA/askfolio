# 28e — Load timeouts in other service tests
**Status:** in-progress
**Depends on:** 28d
**Human required:** no
**Size:** S
**Deferred:** until after the planned card work (tasks 29 to 35): stress-only, no production risk.
## Goal
The stress runs of task 28d (six full service suites, three in parallel, with 16 CPU burners on 16 cores in the container) still showed three test groups that hit Vitest's 5 s default timeout. They are neither the deadline test nor the PDF worker tests that 28d fixed:
- `packages/service/test/job-offer/route.test.ts` > "rule 9: the offer is never stored, logged or written" > "keeps the pasted and the extracted text out of every state store argument and every log line": 5 s timeouts in at least 5 of 6 runs before 28d and in 5 of 6 after. The route forks a real PDF worker (`extractPdfText` through `testJobOfferEngine`).
- `packages/service/test/tools/resolve.test.ts` > "planted symbolic links (never followed)": 5 s timeouts in at least 2 of 6 runs before 28d and 1 of 6 after. It runs real ripgrep processes.
- `packages/service/test/tools/tools.test.ts` > "no write to the snapshot (rule 4)" > "opens files read only without following links, and calls no writing function": 5 s timeouts in at least 4 of 6 runs before 28d, none in the 6 after.
After this task each of them has a diagnosis (a real child process or file-system work that needs an explicit bound, or a real-time race), and passes under the same load.
## Governing documents
- `docs/06-security-and-abuse.md` §4.6, §13
- `docs/09-job-offer-analysis.md` §2
- `AGENTS.md` "Tests"
- Tasks 28c and 28d (load harness, fake timers, explicit bounds for real children)
## Scope
### In
- Diagnose each group under load, as in 28d; then fake timers, a cheaper setup, or an explicit timeout derived from the bounds of the code under test.
- A load run like 28d's, recorded.
### Out (explicitly deferred to which task)
- Production code changes: none expected; a real defect found is fixed with its own test, or becomes its own task.
## Deliverables
- The fixed test files, execution notes with the diagnosis and the load-run results.
## Acceptance criteria
1. Each group passes at least 30 runs under CPU load in the container, 0 failures.
2. Baseline lint, typecheck, test and build pass.
## Verification
```bash
pnpm --filter @askfolio/service test route resolve tools   # container
pnpm lint && pnpm typecheck && pnpm test && pnpm build     # container
```
## Execution notes
