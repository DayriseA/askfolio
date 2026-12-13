# 01 — Dead code: service, shared, state

**Status:** done
**Depends on:** none
**Human required:** no
**Size:** M

Read `00-overview.md` first.

## Goal

Remove from `packages/service`, `packages/shared` and `packages/state` what no production code uses:
leftovers of the first scaffolding, members with no reader, wrappers that only tests call, branches that
cannot be reached. No behaviour changes.

## Governing documents

- `AGENTS.md` (rules 5 to 7 and 9 for anything near validation and job offers)
- `docs/05-agent-runtime.md` sections 3 (tool context) and 8.4 (memory store retention)

## Scope

### In

**Scaffolding leftovers**

- The `PACKAGE_NAME` constant of `packages/{shared,state,service,cli}/src/index.ts`, with the two tests that
  compare it with its own literal: `packages/service/test/package.test.ts` (the whole file) and the
  `PACKAGE_NAME` assertion of `packages/cli/test/contract.test.ts`.
- `packages/service/src/index.ts` and the `exports` field of `packages/service/package.json`: nothing
  imports `@askfolio/service` (the image runs `dist/main.js`, tests import `src/app.js` and
  `src/service.js`). Confirm that `deploy/Dockerfile`, `pnpm deploy --prod` and
  `packages/service/test/image.test.ts` do not depend on them, then delete. Keep the `start` script.

**Service, agent runtime**

- The runtime event `tool-touch` (`src/agent/events.ts`, and `pendingTouches` / `flushTouches` in
  `src/agent/loop.ts`): both consumers ignore it and use the `onTouch` callback. Keep `onTouch` exactly as it
  is (awaited before the tool result reaches the model: rule 6 depends on it). Rewrite the one test that reads
  the event (`test/agent/loop.test.ts`) on `onTouch`.
- `src/agent/resilient-fetch.ts`: `onResumed`, `ResumedEvent` and the listener set have no subscriber; make
  `renewAgent` private; keep `agentsCreated` only if a test cannot count the calls of the injected
  `createAgent` instead. `isConnectionFailure` is a wrapper only tests call: point them at
  `connectionFailureOf`.
- `src/agent/provider-exhaustion.ts`: `isKeyLimitRefusal` is a wrapper only its test calls; test the
  classifier production uses.
- `src/pipeline.ts`: `RequestState.scope` is written and never read; `CHECK_ORDER` lists `admission` and
  `pdfExtraction`, for which no route supplies a check; the test of `test/pipeline.test.ts` that compares
  `CHECK_ORDER` with a literal copy of itself.
- `ToolContext.version` (`src/tools/index.ts`), never read, with its mention in `docs/05` section 3;
  `TurnTrace.callsInStep` (`src/tools/trace.ts`), read by one test only.
- `usage?` in the inputs of `src/chat/turn.ts` and `src/job-offer/run.ts`: the routes always pass it, one
  test omits it. Make it required.
- `messageSent` passed together with `messages` in `src/chat/persist.ts`, although one implies the other at
  the only call site.
- Names re-exported by `src/tools/index.ts` that nothing imports through it (`Resolved`, `ViewProject`,
  `resolvePath`, `ripgrepArgs`).

**Service, validation and job offer**

- `judgedTexts` (`src/validation/paragraphs.ts`): production uses `judgedUnits`; point the tests at it.
- `inlineCodeSpans` (`src/validation/precheck.ts`): a wrapper only tests call.
- The re-exports of `src/validation/index.ts` that nothing imports through it (`judgeRequestBody`,
  `JUDGE_QUESTION_NAME`, `observationSkip`, `ObserveResult`, `HARD_FLAGS`, `PRECHECK_FLAGS`, `PrecheckFlag`,
  `PrecheckResult`, `precheck`, `SYMBOLS`).
- `src/validation/judge-client.ts`: the `if (last === undefined)` after the retry loop cannot be reached.
- `src/job-offer/phases.ts`: the aliases `REQUIREMENTS_MAX_OUTPUT_TOKENS`, `REPORT_MAX_OUTPUT_TOKENS` and
  `ReportDraftSchema` (two names for one shared value each); the `line N column M` branch of
  `parseErrorOffset`, which Node 26 never produces, with the test that feeds it a made-up message.
- `PHASE_B_EMPTY_NOTES` (`src/job-offer/phases.ts`, passed as `emptyAnswer` in `src/job-offer/run.ts`): the
  loop appends this text to its result text, which the job-offer run never reads (it uses
  `responseMessages`). First confirm that the text does not reach `responseMessages`, so that the request
  of phase C stays byte-identical; then let the loop take no sentence for this caller and drop the constant.
  Keep the `emptyAnswer` signal of the result.

**Service, state and startup**

- `StateHolder.recordObservation` (`src/state/holder.ts`): no caller, observation goes through the lease.
- `TurnLease.degraded`: no reader.
- `ConcurrencySlots.run` (`src/state/slots.ts`): only its own test calls it.
- The re-export of `retryAfterSeconds` in `src/state/clock.ts` and of the type `StoreKind` in
  `src/state/holder.ts`.
- `StartDeps.budget` and `StartDeps.state` (`src/service.ts`): no caller, not even a test.
- The default `paths = new Map()` of `createSnapshotVersion` (`src/snapshot/version.ts`) and its docstring:
  both callers pass `paths`.

**Shared**

- `CLI_COMMANDS` (only the type `CliCommand` is used: keep the type), `KNOWN_VARIABLES` and the assertion
  that is its only user, `ServiceConfig.sessionSecretGenerated`, `formatScope`.
- `ProjectIdSchema` (`src/scope.ts`) is used by a test only, while `src/tools.ts`, `src/sse.ts` and
  `src/job-offer.ts` each restate the same schema inline: use it in the three places.
- Type aliases referenced nowhere: `AcceptedFinding`, `ConfigLimits`, `ErrorDetail`, `ErrorLimit`,
  `SessionId`, `TurnKind`, `Located`, and `PhaseA` in `packages/service/src/job-offer/phases.ts`.
- The `supportedFormatVersions` option of `validateSnapshot` (`src/node/validate-snapshot.ts`): the manifest
  schema accepts format 1 only, so the option can only reject valid snapshots. Remove the option and the
  `[1]` the CLI passes (`packages/cli/src/build/orchestrate.ts` and two CLI tests); the rule-1 message takes
  its list from `SUPPORTED_FORMAT_VERSIONS`; the test that passed `[2]` uses a manifest with
  `formatVersion: 2`.

**State**

- `visitorCeilingReached` (`src/rules/admission.ts`) is used in its own file only: remove the export.
  `FUNCTION_ERROR_CODES` (`src/errors.ts`): only its derived type is imported.
- The method `ConvexStateStore.exportQuestionLogPage`: only a test calls it, the CLI uses the free function.
- The `logRetentionDays` option of `MemoryStateStore` and its range check: the service never passes it and
  `docs/05` section 8.4 says the memory store applies the shared defaults. Remove it with the tests that
  exist only for it; the retention test uses the default.
- Names re-exported by `src/rules/index.ts` that nothing imports through it.
- The comment of `src/convex-functions.ts` that names `test/convex/functions.test.ts` for a check that lives
  in `test/convex/guard.test.ts`.

### Out

- The type aliases that `docs/03` names as TypeScript types (`DeltaEvent`, `ResultEvent`, `ErrorEvent`,
  `TurnId`, `VisitorShare`): they mirror the document, keep them.
- The `unrecognized_keys` branch of `issueText` in `phases.ts`: keep it (rule 9, no echo of the answer's
  keys).
- The diagnostic getters of `StateHolder` that only tests read, `computeConfiguredCost`, the `budgets`
  override of the agent loop, the `AppDeps.budget` and `AppDeps.state` overrides: test seams, left as they
  are.
- Everything listed under "Deliberately not retained" in `00-overview.md`.
- `utcDay`, `errorClassOf` and the other duplicated helpers: task 03.

## Acceptance criteria

1. Every item above is removed, or listed in "Execution notes" with the reason it stayed.
2. `rg` finds no remaining reference to a removed name outside `dist/`.
3. No test was deleted except those that only exercised a removed item; tests that used a removed wrapper
   now exercise the function production calls.
4. The request sent to the model in phase C of a job offer is unchanged (an existing test that captures the
   request still passes without edit of its expected messages).
5. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
docker build -f deploy/Dockerfile -t askfolio:check .   # on the host: the image still builds without src/index.ts
```

## Notes for the implementer

- The type checker is the first proof: remove, run `pnpm typecheck`, read what breaks.
- `image.test.ts` asserts parts of the Dockerfile and of `package.json`; read it before touching the
  service manifest.

## Execution notes

Done. Every item of "Scope / In" is removed, except the one listed below. The ways the code differs from the
task text:

- `ConvexStateStore.exportQuestionLogPage` **stays**: `scripts/dev/state-smoke.mjs` calls it
  (`store.exportQuestionLogPage(null)`), so it is not used by a test only. Whether to keep it goes with the
  owner's decision on `state-smoke.mjs` ("Deferred" in `00-overview.md`).
- `ProjectIdSchema` is now `z.string().regex(PROJECT_ID_PATTERN)`, with no custom message, and it replaces the
  three inline copies. Its old message (`must match ^…$`) was read only by a test. Keeping it would have
  changed the issue text of a job-offer report whose `projectId` is invalid: Zod 4 reports a failed union
  through the branch that failed, and that text goes into the repair message sent to the model (rule 7).
- `tool-touch`: `TurnTrace` now receives the caller's `onTouch` as it is. The loop test checks the order on a
  log of the events and the `onTouch` calls.
- `resilient-fetch`: the `agentsCreated` getter is removed. The tests count the calls of an injected
  `createAgent`. The gap-detector test reads the `resumed` log line instead of the removed listener.
- `isConnectionFailure`, `isKeyLimitRefusal`, `judgedTexts` and `inlineCodeSpans`: their tests now call
  `connectionFailureOf`, `classifyProviderFailure` (through the existing `exhausted` helper), `judgedUnits` and
  `codeSpansOf`. To be callable from the test, `codeSpansOf` and its `CodeSpan` type are now exported.
- `judge-client.ts`: removing the unreachable `last === undefined` branch needs `last` to be definitely
  assigned, so the two-round loop is unrolled. The abort checks and the retry run in the same order as
  before.
- `PHASE_B_EMPTY_NOTES`: confirmed that the empty-answer text goes only into `TurnResult.text`. Phase C uses
  `responseMessages`, taken from the AI SDK's `stream.responseMessages`. `AgentLoopInput.emptyAnswer` is now
  optional, and nothing is appended without it. The `emptyAnswer` flag of the result is unchanged. The job-offer
  tests that capture the requests pass with no change to their expected messages.
- `messageSent`: `buildFinishTurnInput` derives it from `messages !== null`. The parameter of `isSaved` is now
  named `delivered`, and `isSaved`, used in its own module only, is no longer exported.
- `CHECK_ORDER` now ends at `concurrency`. The header comment of `pipeline.ts` says that admission and PDF
  extraction run in the route handler, after the checks. `docs/03` §2.1 still describes the whole order and
  needed no change.
- `rules/index.ts` keeps its `export *` lines. `visitorCeilingReached` is no longer exported by
  `admission.ts`. The five other names nothing imports (`DailySaltDoc`, `QuotaCheck`,
  `SessionCreationDecision`, `TurnAdmissionDecision`, `TurnAdmissionState`) are types that appear in the
  signature of an exported function or in `StateTables`: they stay exported with them, rather than replacing
  the wildcard exports by name lists.
- Tests deleted: `packages/service/test/package.test.ts`, the `PACKAGE_NAME` test of the CLI contract,
  `CHECK_ORDER` against its own copy, the `ConcurrencySlots.run` test, the `KNOWN_VARIABLES` test, the
  `line N column M` assertion, and the `logRetentionDays` range assertions. The memory retention test uses the
  default (30 days).
- `docs/05` §3 no longer names the snapshot version as a field of `ToolContext`: the scope view holds it.

Follow-ups noticed, not done:

- `Located` is gone from `@askfolio/shared`, but `docs/05` §3 still names it as an interface in its type
  sketch. The sketch describes shapes, so it was left alone, but a reader may look for the type.
- `packages/service/test/chat/helpers.ts` defines its own `StoreKind` type, unrelated to the service's.

