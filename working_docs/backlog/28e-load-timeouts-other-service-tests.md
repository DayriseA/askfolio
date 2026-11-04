# 28e — Load timeouts in other service tests
**Status:** done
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
### Diagnosis
- Load harness: 28d's, in the container (16 CPUs). N `while :; do :; done` burners, then `seq 1 RUNS | xargs -P PAR` runs `timeout 300 npx vitest run <files> --reporter=verbose` in `packages/service`. It counts non-zero exits and lists `×` lines and the durations of the target tests. The three files ran together.
- Reproduction before the fix, 32 burners, 8 in parallel, 16 runs of the three files plus a temporary probe (not committed) that timed each phase. One failure: `tools.test.ts` "no write to the snapshot" timed out at 5 s. Maximum durations: rule 9 3.2 s, links 4.6 s, root link 2.6 s, rule 4 5.1 s. Idle they take 0.3 to 0.5 s.
- Probe, idle and then under that load:
  - Writing the full tool fixture (`toolSnapshot()`, about 410 files with the 400-file `big` project): 0.3 s idle, 1.5 to 4.0 s under load.
  - Writing it read only and loading it (`toolSnapshot({ readOnly: true })`): 0.4 s idle, 2.7 to 5.8 s under load.
  - Four ripgrep searches of `demo-public/files`: 0.03 s idle, 0.3 to 0.6 s under load. One search of the whole `all` view: 0.07 to 0.2 s.
  - One real extraction of `offer.pdf`: 0.26 s idle, 2.0 to 3.7 s under load. One of `pages-21.pdf`: 0.24 s idle, 1.1 to 2.6 s.
- `tools.test.ts` "no write to the snapshot (rule 4)": file-system work, not a race and not a child. The test wrote and loaded its own read-only snapshot (task 17). That copy is identical to the one the file's `useToolSnapshot` beforeAll writes once (60 s hook timeout). Its 2.7 to 5.8 s was almost all of the test's time. The tool calls under test, one ripgrep included, took about 0.2 s. Nothing in a `SnapshotVersion` is changed by the tools: its only memo is the prompt's scope-block cache.
- `resolve.test.ts` "planted symbolic links": mostly file-system work, plus real children. Each test wrote the full writable fixture (1.5 to 4 s under load), though they only use `demo-public` and `demo-private`. Then the first test spawns 8 real ripgrep processes (2 scopes × 4 queries), 0.3 to 0.6 s per scope under load. The refused paths never reach ripgrep: `searchFiles` returns the resolver's error before it spawns. Each search is bounded by the code: `SIGKILL` at `ASKFOLIO_TOOL_SEARCH_TIMEOUT_MS` (3 s). A search killed that way returned `matches: []` with `truncated: true`, so the test would have passed without proving anything.
- `route.test.ts` "rule 9": real child processes, like the pdf-worker tests of 28d. The test runs two real extractions in a row (`offer.pdf`, then the refused `pages-21.pdf`), 3 to 6 s together under load. Under the 28d stress (six full suites, three in parallel, 16 burners), that passed 5 s. Each extraction is bounded by its own `SIGKILL` at `ASKFOLIO_PDF_TIMEOUT_MS` (10 s). No hang was seen.
- No production defect found. No real-time race: none of the three depends on the order of two timers.
### What was done
- `test/tools/tools.test.ts`, rule 4: a cheaper setup. The test uses the file's read-only snapshot (`snapshot()`), with the same modes and the same loader. The spies are still cleared after every write of the fixture, so the assertions are unchanged (two `open` calls, read only, `O_NOFOLLOW`, no writing function). The unused `toolSnapshot` import is gone.
- `test/tools/resolve.test.ts`, "planted symbolic links":
  - Cheaper setup: both tests write a snapshot of `LINK_PROJECTS` (`demo-public` and `demo-private`, the projects the links point into and out of), not the full fixture. The links, paths, scopes and assertions are unchanged.
  - Explicit bound for the real children. The first test's timeout is `SCOPES.length × QUERIES.length × DEFAULT_BUDGETS.toolSearchTimeoutMs + 5 s` = 29 s, with a comment on how it is derived.
  - Each of the 8 searches must also be complete (`truncated: false`). A search killed at its timeout now fails on that check, which names the cause, instead of passing on an empty result.
- `test/job-offer/route.test.ts`, rule 9: explicit bound. The describe gets `forks(2)` = 2 × `ASKFOLIO_PDF_TIMEOUT_MS` + 5 s = 25 s, with a comment. Both real extractions stay, so rule 9 is still checked against a real extracted PDF text and a real refusal.
- `forks` moved from `pdf-worker.test.ts` to `test/job-offer/helpers.ts`, so both files share one derivation. Its default is `LIMIT_DEFAULTS.ASKFOLIO_PDF_TIMEOUT_MS`. `pdf-worker.test.ts` passes its own `DEFAULTS.timeoutMs` (10 s, unchanged), so its timeouts do not change.
- No production code change, no contract change, no paid call, `docs/` unchanged.
### Verification
- Idle, container: `vitest run` of the three files and `pdf-worker.test.ts`: 75 passed. Rule 4 went from 485 ms to 23 ms, the links test from 413 ms to 128 ms, the root-link test from 296 ms to 17 ms. Rule 9 stayed at 522 ms. Biome (`npx biome check` on the changed files; the root `pnpm lint` runs `biome check .`) and the service typecheck clean.
- Acceptance load run, container, after the fix (commit `4dceb57`): 32 burners on 16 CPUs, 12 in parallel, 32 runs of `vitest run test/job-offer/route.test.ts test/tools/resolve.test.ts test/tools/tools.test.ts --reporter=verbose`, each under `timeout 300`. Result: 32 runs, 0 failures, so each group passed 32 times. Durations (median / max):
  - rule 9: 2.7 s / 3.4 s (bound 25 s);
  - links: 0.74 s / 1.2 s (bound 29 s; 4.6 s before);
  - root link: 79 ms / 141 ms (2.6 s before);
  - rule 4: 129 ms / 236 ms (5.1 s and a timeout before).
  The slowest test of the run was outside the groups: "PDF uploads" > "answers 422 for encrypted, 21-page, unreadable and image-only PDFs", 7.6 s against its own 60 s timeout (five real extractions).
- At this load rule 9 peaked at 3.4 s, so this run does not reach the 5 s that the full-suite stress run reached. Its fix does not depend on the load: the test's timeout is derived from the extraction's own `SIGKILL`. The full-suite stress run was not repeated (frugality: three files only).
- Baseline once in the container (`pnpm lint && pnpm typecheck && pnpm test && pnpm build`): passes. Tests: shared 312, state 273, widget 219, cli 701, service 818, all passed.
- No container or burner left running.

### Review
Independent review: approved, no blocking or should-fix finding. The reviewer confirmed that each group keeps its intent (the same read-only snapshot for rule 4, the same six links and nine refused paths, both real PDF extractions for rule 9), that the bounds are derived correctly (2 × 4 × 3 s + 5 s = 29 s; `forks(2)` = 25 s at `ASKFOLIO_PDF_TIMEOUT_MS` 10 s) and that `truncated: false` removes a vacuous pass. Its own load check (32 burners, 8 runs of the three files): 8/8 passed. Two nits applied: the ripgrep count comment in `resolve.test.ts`, and the Biome wording above.
