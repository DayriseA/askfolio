# 11 — Tests of service, state and shared: redundancy, names, placement

**Status:** done
**Depends on:** 10
**Human required:** no
**Size:** M-L

Read `00-overview.md` first.

## Goal

In `packages/service`, `packages/state` and `packages/shared`: remove tests that assert what another test
already asserts with nothing added, tests that compare a constant with itself or pin a text already pinned
byte for byte, and give test files the name of what they cover. Source code is not touched.

## The rule for deleting a test

A test is deleted only when another test, which stays, asserts the same behaviour at the same or a more
realistic level. Before each deletion, name the surviving test in the commit message or the execution
notes. When two tests overlap in part, keep the stronger one and move the extra assertion into it. When in
doubt, keep the test. Keep one test per distinct responsibility.

## Governing documents

- `AGENTS.md`: "Tests"; rules 5 to 7 and 12 (their tests are the last to be thinned)
- `docs/05-agent-runtime.md` sections 1.1, 5.4 and 8.5; `docs/09-job-offer-analysis.md` section 4

## Scope

### In

**Service: agent**

- Provider exhaustion (a 402, a key-limit 403, a moderation 403 that does not count) is asserted at five
  levels. The three tests of `test/agent/loop.test.ts` assert what
  `test/agent/provider-exhaustion.test.ts` asserts through the real provider package, with a weaker,
  hand-built error: delete them. `test/agent/service-wiring.test.ts` starts three services for the same
  pair of outcomes; one proves that `service.ts` wires the callback: keep one. Keep the classification
  unit tests, the real-provider tests and the route tests.
- `test/agent/prompts.test.ts`: the system prompt is pinned by its digest per version and by byte equality
  with `docs/05` section 1.1. Seven more tests restate whole lines of it, with titles tagged by the version
  that introduced each. Keep the digest test, the byte-equality test, and one test that groups the negative
  guards (no model name, no "budget", no "environment variables"); drop the verbatim positive checks and
  the version tags of the titles. Leave the table of past digests alone.
- How segment 1 and the scope block are joined is asserted at four levels: delete the one of
  `test/agent/failover.test.ts`, which the end-to-end test subsumes. The `describe("the default
  configuration")` of `test/agent/anthropic.test.ts` covers the OpenAI-compatible default path: move it to
  the provider or request tests.

**Service: chat and validation**

- `test/chat/review.test.ts` covers the hard stream bound and the validation ledger rows written when
  `validate` throws; its name says neither. Rename it `stream-bound.test.ts` and move the ledger-rows
  describe to `test/chat/persistence.test.ts`.
- The assertion "exempting every span does not unblock the measured bypasses" is made in
  `test/validation/judge-address.test.ts`, `paragraphs.test.ts` and `validate.test.ts`. Keep the pre-check
  level one and the layer level one; delete the one of `paragraphs.test.ts`, which tests the pre-check from
  the per-paragraph file.
- `test/validation/rubric.test.ts`: the rubric is pinned byte for byte against `docs/05` section 5.4, and
  its version and size are checked. Seven more tests assert phrases and paragraph counts of the same text.
  Keep the byte equality, the version and the size bound; drop the phrase assertions. Same for the ten
  phrases of the job-offer prompt asserted in `test/job-offer/postprocess.test.ts`.
- The refusal tests sit in `test/validation/policy.test.ts`: move them to a `refusal.test.ts`.

**Service: job offer**

- There is no `phases.test.ts`: the retry, repair and length logic of `runStructuredPhase`, a function over
  a mock model, is tested only through the whole HTTP route, in `route.test.ts`,
  `structured-phases.test.ts` and `parse-failures.test.ts`, which overlap (the same length-failure path on
  two phases; "retried once with a larger cap" twice; fenced or prose-wrapped JSON parsed in two files).
  Create `test/job-offer/phases.test.ts` with the unit-level cases of `runStructuredPhase` and
  `parseModelJson`, merging the two files named after past work into it. Keep at the route about three
  cases: a schema failure ending in `internal_error`, a length failure ending in `service_unavailable`, and
  the check that no character of the answer reaches the logs.
- `test/job-offer/route.test.ts` loops over five real PDFs, each forking a real extractor, to assert one
  mapping (`ok: false` gives `422 document_unreadable`) that `test/job-offer/pdf-worker.test.ts` asserts
  per reason. Keep the scanned PDF (the `too_short` branch) and one stubbed failing extraction.
- Two tests of `route.test.ts` validate again a report the SSE decoder of the harness already validated:
  assert the expected content instead.
- The `PdfQueue` tests sit in `test/job-offer/multipart.test.ts`: move them to a `pdf-queue.test.ts`.

**Service: state and startup**

- The classification of a state store error is tested at four levels, one of them
  `packages/state/test/http-caller.test.ts`, which owns it. In the service keep the tests of
  `switchesToDegraded`'s own decision and one end-to-end switch per level.
- Four tests of `test/state/degraded-recovery.test.ts` are the one-chunk case of tests in
  `degraded-replay-chunks.test.ts` on the same harness (a failed replay retried at the next probe; a commit
  followed by a timeout; a replay refused as a function error; calls waiting during the replay). Fold them
  into the chunked tests or delete them.
- `test/state/select.test.ts` holds store selection, the startup budget read and the unit tests of
  `StateHolder`. Move the last two blocks to `wiring.test.ts` and `holder.test.ts`.
- `test/config-startup.test.ts`: two tests re-assert single configuration rules that
  `packages/shared/test/config.test.ts` owns. Keep what the service adds: an invalid configuration exits 1
  and prints the name and the rule, never the value.

**State**

- `test/convex/functions.test.ts`, "the budget refusal of turns.admit and sessions.create": the conformance
  suite asserts the same on the same Convex functions.
- `test/memory.test.ts`, "a function error leaves no partial write": it fails in schema parsing before any
  write, so it cannot detect a partial write; the conformance suite asserts the real property on both
  stores.
- `test/rules.test.ts`, "the shared contract imports no Node module": `packages/shared/test/package.test.ts`
  and the shared `tsconfig.json` already cover every shared source file.
- `test/convex/replay-cost.test.ts`: `expect(tables.sessions.every(...)).toBe(true)` also passes when no
  session was created. Assert the number of sessions first.

**Shared**

- `test/limits.test.ts`: three tests restate as literals a dozen defaults that `config-docs.test.ts` already
  ties to `docs/10`. Keep the relational checks and the pins of fixed constants that have no variable;
  delete the literal pins of `LIMIT_SPECS`. If the owner wants the cost ceilings of rule 12 pinned as a
  tripwire, keep those only and say so in the test's comment.
- `test/package.test.ts`: "sources import only zod and each other" is implied by the import-graph test and
  by the type check; "the root entry exports these names" asserts what every consumer's type check
  enforces. Keep the import-graph test and the built-package test.

### Out

- The conformance suite, `rules.test.ts`'s boundary loops, the guard tests, the fail-closed tests of the
  validation layer, the degraded-budget property tests: kept as they are.
- `test/image.test.ts` and its exact-text checks; the tests under `test/dev/`: kept.
- New tests, except the unit-level cases of `phases.test.ts` that replace route-level ones.
- Widget and CLI tests: tasks 12 and 13.

## Acceptance criteria

1. For every deleted test, the execution notes name the test that still asserts the behaviour.
2. No file under `packages/*/src` changes.
3. File names say what they cover: no test file of these three packages is named after a past work item.
4. Rules 5, 6, 7 and 12 each keep at least the tests they had at the route or store level.
5. The execution notes give the number of tests per package before and after.
6. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- Work file by file, one commit per cluster, so that a reviewer can check each deletion against its
  surviving test.
- `git mv` for renames, so that history follows.

## Execution notes

Tests per package, before → after: shared 416 → 413, state 325 → 337, service 1010 → 962
(widget 458 and cli 907 unchanged). State grows because the classification table of
`classifyStateError` moved from the service into `packages/state/test/convex-errors.test.ts` (15
cases). No file under `packages/*/src` changed. Renames were done with `mv`, not `git mv` (the
work is left unstaged); git detects them at commit.

**Deleted, with the test that still asserts the behaviour**

| Deleted (file: title) | Still asserted by |
|---|---|
| service `agent/loop.test.ts`: "sets the provider-402 budget flag on HTTP 402 and does not retry" | `agent/provider-exhaustion.test.ts`: "a key-limit 403 sets the flag after one request, like a 402" (402 case: one request, flag, mirror exhausted, `provider_exhausted`) |
| `loop.test.ts`: "treats a key-limit 403 as a 402: the flag is set, no retry" | same test, key-limit 403 case |
| `loop.test.ts`: "keeps a generic 403 a provider error: no flag" | `provider-exhaustion.test.ts`: "a moderation 403 is a provider error and leaves the budget ok" |
| `agent/service-wiring.test.ts`: "sets the flag of health on the key-limit 403 / a moderation 403 only as exhaustion" (2) | `service-wiring.test.ts`: "sets the provider-402 flag of health when the provider answers 402" (the wiring); the outcomes per body: the two real-provider tests above |
| `agent/prompts.test.ts`: the seven verbatim tests (owner's section, what the assistant is, pronoun, files and paths, private tier, budget and forced stop, nothing variable) | digest test and byte equality with docs/05 §1.1; their negative guards (no model name, "card", "cite", env variables, commands, budget, limit, template, date, owner name) grouped in "names no model, budget, limit, environment variable, command, template, date or owner (D7, D8, D9)" |
| `agent/failover.test.ts`: "instructions joined for the OpenAI-compatible provider are byte for byte segment 1, a blank line, the scope block" | `agent/provider.test.ts`: "the default configuration" / "the tool loop: segment 1, a blank line, the scope block, and the three tools" (end to end); `prompts.test.ts` "joins segment 1 and segment 2 with one blank line"; `failover.test.ts` "the OpenAI-compatible provider: one system string …" |
| `validation/paragraphs.test.ts`: "both bypasses and the merged variants keep their pre-check flags when every span is exempt" | `validation/judge-address.test.ts`: "leaves the flags of every measured bypass and paraphrase unchanged" (its texts, `BYPASS_FR` and the two merged variants, and the full-result equality were moved into it); layer level: `validate.test.ts` "still blocks both measured bypasses when they cite a path of the view" |
| `validation/rubric.test.ts`: the six phrase and paragraph-count tests of `rubric-v4` | "equals the rubric block of docs/05 §5.4 byte for byte" |
| `job-offer/route.test.ts`: "a phase C answer that fails its schema twice ends with error internal_error, spend kept" | merged into the route test of the same opening title (moved from `structured-phases.test.ts`, its shape, done status and question-log assertions added) |
| `route.test.ts`: "an empty answer cut by the output cap is a length failure, retried once with a larger cap" | `phases.test.ts` "is a length failure when it is truncated or empty …" (empty case); route: "a truncated phase A answer is retried at the larger cap; phase C and its repair start at their own cap; every call a ledger row" (the same sequence of a phase A length retry and a phase C repair, caps `[4000, 8000, 4000, 4000]`, six `job_offer` ledger rows) |
| `route.test.ts`: "two empty answers at the cap end with service_unavailable, logged as a length failure" | `phases.test.ts` "is a length failure again after the larger cap …" (empty case); route: "a phase C answer cut at its output cap twice ends with service_unavailable …" (`errorClass: null`); the `requirements` phase label moved into "a phase A answer that fails twice ends before any tool call" |
| `job-offer/structured-phases.test.ts` and `parse-failures.test.ts` (files) | the ledger rows after a retried or repaired phase stay asserted at the route: "a truncated phase A answer …; every call a ledger row" (six), "gets a repair that names the unescaped quote …" (five), "a phase C answer cut at its output cap twice …" (five), "retries a cut answer at the larger cap …" (six `job_offer`); every test moved, to `phases.test.ts` (unit level over `runStructuredPhase` and `parseModelJson`) or to `route.test.ts`; see "Moved" |
| service `state/degraded-switch.test.ts`: the 15 cases of "switches on %s" / "never switches on %s" | classification: `packages/state/test/convex-errors.test.ts` (same table, moved, with the reason of each outage); the decision: `degraded-switch.test.ts` "switches on a StateUnavailableError of the Convex side, never on a StateFunctionError" and "never switches on an unclassified error, nor on any error of a memory store" |
| `degraded-switch.test.ts`: "a %s switches to memory …" for connection, http503, timeout, refused (4 of 5) | the unauthorized case stays ("a refusal for a wrong secret switches to memory and the request still succeeds"): the only fault that sends a wrong secret, so its check that the log never holds that secret can fail; the reason of each fault: `convex-errors.test.ts` |
| `state/degraded-service.test.ts`: "switches on an HTTP 503 from the deployment", "switches on a refusal by the deployment (HTTP 4xx …)", "switches on a call past ASKFOLIO_STATE_TIMEOUT_MS" | the service-level switch: "starts degraded with an unreachable URL and creates sessions (201)"; classification of 5xx, 4xx and timeouts: `packages/state/test/http-caller.test.ts`; the configured timeout reaching the caller: `select.test.ts` "builds a ConvexStateStore with the configured timeout …" |
| `state/degraded-recovery.test.ts`: "stays degraded on a failed replay and replays at the next probe, once" | `degraded-replay-chunks.test.ts` "a failure at the first chunk sends nothing twice and replays everything later" (health degraded and the `state_recovery_failed` line moved into it) and "%s at chunk 3 of 4 …" |
| `degraded-recovery.test.ts`: "a replay that commits and then times out errs on the safe side …" | `degraded-replay-chunks.test.ts` "a chunk that commits and then times out" / "is sent again …" |
| `degraded-recovery.test.ts`: "a replay refused as a function error stays degraded and does not switch twice" | "%s at chunk 3 of 4 …" (validator, handler), with `unavailable: false` and one `state_degraded` line moved into it |
| `degraded-recovery.test.ts`: "wait for the replay and run on Convex once it succeeded" | `degraded-replay-chunks.test.ts` "wait for the gate and run on Convex once the last chunk committed" |
| `config-startup.test.ts`: "refuses Turnstile test keys in production" | `packages/shared/test/config.test.ts` "Turnstile test keys fail in production" (now over both the always-passing `1x…AA` and the always-failing `2x…AA` secret, with the two error texts moved into it) |
| `config-startup.test.ts`: "refuses to start in production, naming the variable" (DEBUG_LOG_REJECTED_CANDIDATES) | `shared/test/config.test.ts` "ASKFOLIO_DEBUG_LOG_REJECTED_CANDIDATES=true fails in production, naming it"; exit 1 and name-not-value: the first two "invalid configuration" tests |
| state `convex/functions.test.ts`: "other turns in flight: rate_limited …; no room for one turn: closed" | conformance `admission.ts` "admitTurn: daily budget" and `salts-and-sessions.ts` budget refusals, run on the Convex functions by `convex/conformance.test.ts` |
| state `memory.test.ts`: "a function error leaves no partial write" | conformance `finish.ts` "an inconsistent or incomplete input is a function error and writes nothing" (both stores) |
| state `rules.test.ts`: "the shared contract imports no Node module" | `shared/test/package.test.ts` "the root entry's sources never reach src/node/" (import graph) and the shared type check (`types: []`) |
| shared `limits.test.ts`: "leave the job-offer analysis its own ceilings", and the `LIMIT_SPECS`/`LIMIT_DEFAULTS` literals of "have the values of D9" | `config-docs.test.ts` "every numeric variable has the documented default and range" |
| shared `package.test.ts`: "sources import only zod and each other", "the root entry exports these names" | the import-graph test (every source file is reachable from `index.ts`) and the type checks; `built-package.test.ts` |

**Added**: `job-offer/phases.test.ts`, the unit cases of `runStructuredPhase` that replace the
route-level cases of the two merged files; `job-offer/route.test.ts` "answers 422 for an image-only
PDF and a failed extraction, after admission" replaces the five-PDF loop (scanned PDF plus a stubbed
`encrypted` extraction; the reasons per PDF: `pdf-worker.test.ts`).

**Moved or renamed**: `chat/review.test.ts` → `chat/stream-bound.test.ts`, its "validation ledger
rows" describe → `chat/persistence.test.ts`; `anthropic.test.ts` "the default configuration" →
`provider.test.ts`; the refusal tests → `validation/refusal.test.ts`; the `PdfQueue` tests →
`job-offer/pdf-queue.test.ts`; `select.test.ts` "startup budget read" → `state/wiring.test.ts`,
"state holder" → `state/holder.test.ts`; `postprocess.test.ts` "parses a phase answer …" →
`phases.test.ts`; `degraded-recovery.test.ts` "probes never overlap" into its first describe (its
describe held nothing else); `memory.test.ts` describe "atomic sections" → "function errors";
`MERGED_CODE`, `MERGED_WALKTHROUGH` (validation) and `truncated`, `unescapedQuote` (job offer) into
the shared test helpers of their directory. `replay-cost.test.ts` asserts the number of sessions
before `every`. The two re-validations of a report in `route.test.ts` assert the summary and lists
instead (also the one of the moved "is accepted without a repair …").

**Done differently, and why**

- The ten phrases of the job-offer prompt in `postprocess.test.ts` stay: unlike the rubric and the
  system prompt, `prompts/job-offer.md` is not pinned byte for byte or by digest anywhere, so they
  are its only check. A digest test like the system prompt's would be a new test.
- Six structured-phase cases stay at the route instead of about three: a schema failure ending in
  `internal_error`, a length failure ending in `service_unavailable`, the repair of an unescaped
  quote whose log holds no character of the answer, plus "is accepted without a repair when a valid
  report is followed by more text" (the only test of the `job_offer_answer_extracted` log line),
  "a truncated phase A answer is retried at the larger cap; phase C starts at its own cap" (phase
  labels in the log, each phase starting at its own cap, and the ledger rows of a phase A length
  retry and a phase C repair: six, all `job_offer`), and "a phase A answer that fails twice
  ends before any tool call". "A repeated phase C after a rejection" (the `report_rewrite` phase)
  and "the reasoning effort (D9)" are route-level and moved to `route.test.ts` unchanged.
- The cost-ceiling literals of rule 12 in `limits.test.ts` stay as a tripwire, said in the test's
  comment: rule 12 forbids weakening them, and the owner's word on removing them is not given.
- Of the service's state-error tests, "one end-to-end switch per level" is read as one at the holder
  level (degraded harness, the `unauthorized` fault) and one through the running service
  (unreachable URL).

**Follow-ups noticed**

- `prompts/job-offer.md` has no digest or byte-equality test (see above); a digest table like the
  system prompt's would make its phrase checks removable.
