# 05 — State contract and package: `StateStore` interface, memory store, conformance suite
**Status:** done
**Depends on:** 04
**Human required:** no
**Size:** L
## Goal
The workspace package `@askfolio/state` (`packages/state`) exists and is wired into the repository tooling (dependency check, dev container). The `StateStore` interface of `docs/05-agent-runtime.md` §8.2 and the Zod schemas of the records it exchanges live in `@askfolio/shared` (types inferred; S52 answer: a contract between `service` and `state`). `@askfolio/state` exports the error classes that tell an outage from a bug (used by degraded mode, D20), and `MemoryStateStore`, a complete in-process implementation of every operation and retention rule. A conformance suite, written once against the interface, passes on `MemoryStateStore` and will run unchanged against `ConvexStateStore` in task 06. The admission, budget and retention rules are pure functions free of Node built-ins, so the Convex functions of 06 reuse them inside the Convex runtime.
## Governing documents
- `docs/05-agent-runtime.md` §8 (intro: identifiers, epoch milliseconds, `toWellFormed()`), §8.1 (tables and fields, conversation model, history replay cap), §8.2 (interface, operations, what each does atomically), §8.4 (retention rules; `MemoryStateStore` applies them hourly), §8.5 (what the memory store must offer degraded mode: seeding from counters, replay export), §9.2 (budget check with `reserved`)
- `docs/03-api-contract.md` §2.1 (order of the admission steps, nothing consumed on refusal), §4.2 (session record created on first use for a valid token), §5 (conversation model), §10 (limits, `Retry-After`)
- `docs/06-security-and-abuse.md` §4.2, §4.4 (quotas, off-topic revocation), §9 (IP hashes only), §13 ("State store" and "Input to the store" bullets)
- `docs/02-architecture.md` §3.2 (state store client), §3.5 (`packages/state`), §4 (layout)
- `docs/10-configuration-reference.md` §2.5 (quota variables), §2.7 (state store variables)
- `docs/decisions/D19-convex-state-store.md`, `D20-degraded-mode-without-state-store.md`
- `docs/11-roadmap.md` §1.3
- `AGENTS.md` (dependency direction, Development environment: one `node_modules` volume per workspace project, rules 9, 11, 12, 17)
- `00-spec-feedback.md` S27 (named constants), S48 (life counters purged with their session), S52 (answered: interface and record schemas in `@askfolio/shared`, `now` supplied by the caller), S23 (off-topic counting)
## Scope
### In
- Package `packages/state`: `package.json` (`@askfolio/state`, version `0.1.0`, `"license": "MIT"`, ESM, `exports` for the root entry, scripts `build`, `test`, `typecheck` like the other packages), strict `tsconfig.json`, Vitest configuration, dependency `@askfolio/shared: workspace:*` and nothing else at runtime in this task.
- Repository plumbing, in this task's commit:
  - `scripts/check-deps.mjs`: `ALLOWED` gains `@askfolio/state: ["@askfolio/shared"]`; `@askfolio/service` and `@askfolio/cli` may depend on `@askfolio/state`; `@askfolio/widget` may not; the header comment states the new direction (`AGENTS.md`).
  - `deploy/dev/compose.yml`: named volume `node_modules_state` mounted at `/workspace/packages/state/node_modules`, declared under `volumes:`; `deploy/dev/Dockerfile`: the mount point `/workspace/packages/state/node_modules` in the `mkdir -p` list (the wrapper refuses to run until both exist).
  - `pnpm-lock.yaml` updated (`pnpm install` in the container), and the host's `pnpm install` so that the host `pnpm lint` keeps working.
- Contract in `@askfolio/shared` (`packages/shared/src/state-store.ts`, exported from the root entry, free of Node built-ins), exactly the operations of `docs/05` §8.2: the `StateStore` interface and Zod schemas with inferred types for `BudgetState`, `CounterValue`, `Admission<T>`, `AdmittedTurn` (with the history in `seq` order), `CreateSessionInput`, `AdmitTurnInput` (with `kind: "chat" | "job_offer"`, so job-offer quotas use their own keys), `FinishTurnInput` (ledger rows, `saved` flag, the two messages when saved, the question-log row, the off-topic flag), `SpendRow`, `QuestionLogRow` (the fields of `docs/05` §8.1 `question_log`), `ReplayInput`. Limits, the budget and `reservedUsd` travel as arguments, and every operation that depends on time receives `now` (UTC epoch milliseconds) from the caller (S52 answer; `dailySalt` and `budgetState` take the `day` derived from the same clock), so no implementation reads configuration or a clock of its own and both share the tests' fake clock.
- Errors (`src/errors.ts`): `StateUnavailableError` (transport failure, timeout, refusal by the deployment, `state_unauthorized`: the classes that switch to degraded mode, `docs/05` §8.5) and `StateFunctionError` (argument validation or handler error: never switches). Both carry an error class name and never the call arguments.
- Rules (`src/rules/`, pure, no `node:` import, no I/O, unit-tested on their own): UTC window starts for `hour`, `day`, `life`; `Retry-After` seconds (session quotas: until session expiry); the admission order of `docs/03` §2.1 (session record: created on first use for a valid token, refused when revoked; conversation: owned by the session, same scope, fewer than the maximum turns; session quotas; IP quotas; daily budget `total_usd + reservedUsd >= budgetUsd` sets `exhausted_at` and refuses); counter keys (`session:<id>:msg`, `session:<id>:job`, `session:<id>:off_topic`, `ip:<hash>:msg`, `ip:<hash>:sessions`, `ip:<hash>:job`); retention cut-offs of `docs/05` §8.4 with the named constants of `@askfolio/shared`.
- `MemoryStateStore` (`src/memory.ts`): every operation of the interface over in-process maps, one synchronous critical section per operation (so an operation is atomic like a Convex mutation); refusals write nothing but `exhausted_at`; `finishTurn` writes ledger rows and the daily total for every accepted turn, the conversation (created when new) and its two messages only when `saved`, the question-log row, and counts an off-topic answer, revoking the session at `ASKFOLIO_MAX_OFF_TOPIC_PER_SESSION` (S23); `replayDegraded` raises counters to `max(remote, memory)`, inserts ledger rows, applies revocations; `recordObservation`; `budgetState`; `ping`. Every string argument is made well formed (`toWellFormed()`) before it is stored. Retention: `runRetention(now)` applying the six rules of §8.4, plus `startRetention()`/`stopRetention()` for an hourly in-process timer (`unref`).
- Degraded-mode hooks, used by task 16: a constructor option to start from known counter values and revoked sessions, and `exportForReplay()` returning the ledger rows, counters and revocations recorded since creation.
- Conformance suite (`test/conformance/`): one exported `describeStateStoreConformance(name, makeStore)` with a fake clock, covering salts (first candidate stored, later candidates ignored, a new day gets a new salt), session creation (per-IP hourly quota with `Retry-After`, budget refusal, nothing written on refusal), admission (every refusal code in the order of §2.1, session record on first use, revoked session, conversation ownership and scope mismatch, turn limit, session and IP quotas per window, budget with `reservedUsd`, `exhausted_at` set), `finishTurn` (ledger and daily total, conversation only when saved, `turns + 1`, question-log row, off-topic revocation at the limit), `recordSpend`, `replayDegraded`, `recordObservation`, retention with fixtures straddling every threshold (including `life` counters of purged sessions, S48, and salts of past days), lone surrogates stored as U+FFFD. Run here against `MemoryStateStore`.
### Out (explicitly deferred to which task)
- The Convex schema, functions, crons, guard and `ConvexStateStore`, and running the conformance suite against them: 06.
- Choosing the store from configuration, IP hashing, salt caching, sessions route: 15. The degraded-mode switch, counter cache and degraded budget: 16.
## Deliverables
- `packages/state/{package.json,tsconfig.json,vitest.config.ts}`, `packages/state/src/{index,errors,memory}.ts`, `packages/state/src/rules/*.ts`
- `packages/state/test/conformance/*.ts`, `packages/state/test/{memory,rules}.test.ts`
- `packages/shared/src/state-store.ts`, `packages/shared/test/state-store.test.ts` (schemas accept the documented shapes, reject missing `now`)
- Updates to `scripts/check-deps.mjs`, `deploy/dev/compose.yml`, `deploy/dev/Dockerfile`, `pnpm-lock.yaml`
## Acceptance criteria
1. `node scripts/container.mjs pnpm install --frozen-lockfile` succeeds after the change (the wrapper accepts the new workspace project), and the baseline passes in the container.
2. `node scripts/check-deps.mjs` passes; a throwaway import of `@askfolio/service` from `packages/state/src` (or of `@askfolio/state` from `packages/widget/src`) makes it fail (checked by hand, not committed).
3. The conformance suite passes against `MemoryStateStore`, with every scenario listed under Scope; the suite takes a store factory and contains no reference to `MemoryStateStore` itself.
4. Two admissions racing for the last quota slot admit exactly one (both issued before either resolves).
5. A refused admission leaves every counter, conversation and ledger value unchanged (`exhausted_at` excepted); a `finishTurn` with `saved: false` writes the ledger rows and the question-log row but no conversation document.
6. Retention deletes exactly the documents each rule of `docs/05` §8.4 targets, and nothing at the boundary minus one millisecond.
7. `packages/state/src/rules/` and `packages/shared/src/state-store.ts` import no `node:` module, and the rules import nothing outside `@askfolio/shared` (test greps the sources); `@askfolio/state` defines no `StateStore` shape of its own (it imports them).
8. No test performs a network request.
## Verification
```bash
node scripts/container.mjs pnpm install --frozen-lockfile; echo "exit=$?"                       # 0
node scripts/container.mjs -c 'pnpm --filter @askfolio/state test && node scripts/check-deps.mjs'
node scripts/container.mjs -c 'grep -rn "from \"node:" packages/state/src/rules packages/shared/src/state-store.ts && echo NODE-IMPORT || echo clean'   # clean
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
pnpm install --frozen-lockfile && pnpm lint                                                     # on the host
```
## Notes for the implementer
- S52 answer (supervisor arbitration, 2026-10-21): the interface and the Zod schemas of its records belong to `@askfolio/shared`; `@askfolio/state` holds the implementations, the conformance suite and the Convex functions, which keep `v` validators at their boundary (06). `docs/05` §8.2, `docs/02` §3.2-3.5 and D19 state the same.
- The caller passes `now`; Convex functions use it for windows, expiries and the ledger day, and the server time only in the retention cron (06).
- Identifiers (`session_id`, `conversation_id`) and salts are generated by the service (`docs/05` §8), never by the store: the memory store takes them as inputs, like Convex will.
- Keep the field names of `docs/05` §8.1 (snake_case) in the stored records, so the question-log export columns stay the same across implementations (task 13).
- Raw IP addresses never reach the store (rule 9): inputs carry `ip_hash` only; add a type-level guard (a branded `IpHash` string) if it helps.
- The dev container image is rebuilt automatically by the wrapper when `deploy/dev/Dockerfile` changes (the image tag hashes the Dockerfile); a fresh volume needs one `pnpm install`.
- If the session runs out, split retention (`runRetention`, its timer and its conformance scenarios) into a follow-up task file inserted right after this one in the README sequence table, keeping criteria 1-5 in this task.
## Execution notes

### What was done
- `packages/state` (`@askfolio/state` 0.1.0, MIT, ESM, root export with the `askfolio-source` condition, plus `./package.json` for S55), strict `tsconfig.json`/`tsconfig.build.json`, `vitest.config.ts` with `test/setup.ts` (stubs `fetch` to throw: no test reaches the network). Runtime dependency: `@askfolio/shared` only.
- Plumbing: `scripts/check-deps.mjs` (`state` → `shared`; `service` and `cli` may use `state`; `widget` may not; header updated), `deploy/dev/compose.yml` (`node_modules_state` volume) and `deploy/dev/Dockerfile` (mount point), `pnpm-lock.yaml`.
- `packages/shared/src/state-store.ts` (root entry, `zod` only): the `StateStore` interface and the schemas, types inferred: `BudgetState`, `CounterValue` (key pattern, window-aligned starts), `Admission<T>` (`admissionSchema`, `TurnAdmissionSchema`, `SessionAdmissionSchema`; `retryAfterSeconds` exactly for `rate_limited`/`budget_exhausted`), `AdmittedTurn` (history in `seq` order), `CreateSessionInput`, `AdmitTurnInput` (`kind`, token session, `conversationId` null for a first turn and a job offer), `FinishTurnInput` (consistency refinements), `SpendRow`, `QuestionLogRow` (fields of §8.1 in order, checked against the document), `RecordSpendInput`, `ReplayInput`, `ObservationInput`, `StateLimits` (service configuration key names), branded `IpHash`, `UtcDay`, `utcDayOf`. Also in shared: `SessionIdSchema` extracted in `api.ts`, `toWellFormed` exported from `text.ts`, `RETENTION_INTERVAL_MS` in `limits.ts`; the health enum `BudgetStateSchema` is renamed `HealthBudgetSchema` (no user yet) so `BudgetState` names the store's type as in `docs/05`.
- `src/errors.ts`: `StateUnavailableError` (`transport`, `timeout`, `refused`, `unauthorized`) and `StateFunctionError` (`invalid_argument`, `handler_error`), each with the operation and the underlying error's class name only.
- `src/rules/` (pure, `@askfolio/shared` and relative imports only): windows and `Retry-After`, counter keys, budget, admission decisions (`decideSessionCreation`, `decideTurnAdmission`, which the Convex mutations of task 06 can feed with pre-read documents), end of turn and replay, retention cut-offs, `wellFormed`, document types (`records.ts`).
- `src/memory.ts`: `MemoryStateStore`, every operation in one synchronous section; `seed` option and `exportForReplay()` (task 16); `runRetention(now)` returning the deletions per table, `startRetention()`/`stopRetention()` (hourly, `unref`); `inspect()` for the conformance harness.
- `test/conformance/`: `describeStateStoreConformance(name, makeStore)` over a harness (`store`, `runRetention(now)`, `tables()`) with a fake clock; 62 scenarios covering every item of the Scope list. `test/memory.test.ts` runs it on `MemoryStateStore` plus seed, export, timer, error and atomicity tests; `test/rules.test.ts` unit-tests the rules and greps the boundaries (criterion 7). `packages/shared/test/state-store.test.ts`.
- `docs/05` §8.2: `recordSpend` and `replayDegraded` take `now`; the returned `BudgetState` is that of the day of `now`.

### Decisions and feedback items
- S52 answer, S27 default (named constants), S48 default (purge of every `session:<id>:*` key with its session), S23 default (revocation when the count reaches the limit) applied.
- S60 added (default applied): `now` on `recordSpend`/`replayDegraded`; the kill switch stays tripped for the day and only `admitTurn` sets `exhausted_at`; `Retry-After` rules; expired sessions refused by the store; placeholder session records for revocations and counters of unknown sessions; strict retention thresholds, orphan conversations deleted; whole history returned; strict inputs and function errors.

### Verification
- `pnpm install --frozen-lockfile` in the container: exit 0. `pnpm --filter @askfolio/state test`: 2 files, 96 tests passed; `check-deps`: passed. The `node:` grep: `clean`.
- Baseline in the container: lint (biome 95 files, dependency check passed), typecheck, test (shared 270, state 96, service, cli, widget 1 each), build: all pass. Host: `pnpm install --frozen-lockfile && pnpm lint` passed.
- Criterion 2 by hand: a throwaway `import "@askfolio/service"` in `packages/state/src` and `import "@askfolio/state"` in `packages/widget/src` each made `check-deps` exit 1 (removed).
- Mutation spot checks of the rules (`>=` to `>` on quotas, `<` to `<=` on retention, no sticky kill switch, no S48 purge, no scope check, `min` instead of `max` for `Retry-After`, no off-topic revocation at the limit, no well-forming, no `max` on replay) each fail the conformance suite.

### Follow-ups
- Task 06: the Convex functions reuse `src/rules/` and the placeholder record of S60; the conformance harness needs `runRetention(now)` (fake system time around the internal retention mutation) and `tables()` (`t.run` reading every table, `_id` only on `question_log`).
