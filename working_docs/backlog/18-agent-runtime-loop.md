# 18 — Agent runtime: prompt, LLM client, tool loop
**Status:** done
**Depends on:** 17
**Human required:** no
**Size:** M
## Goal
The service can run one agent turn independently of HTTP: it assembles the byte-stable prompt (segment 1 `system.md`, segment 2 scope block, then the conversation), calls the model through one explicit `@ai-sdk/openai-compatible` provider instance with provider options, resilient fetch, cost extraction and timeouts, runs the bounded tool loop with forced answers, and emits a typed stream of runtime events (text deltas, tool calls, step and usage records, final text) that tasks 19-21 consume. Tested with `MockLanguageModelV4` only.
## Governing documents
- `docs/05-agent-runtime.md` §1 (prompt assembly, `system.md` text, scope block, byte stability, cache control), §2 (provider, options, usage and cost, retries and timeouts, tests), §4 (tool loop), §8 (intro: the state store's `fetch` wraps `resilientFetch`), §8.1 (history replay cap), §9.1 (per-call cost)
- `docs/02-architecture.md` §8 (prompt layout, language)
- `docs/decisions/D02-…`, `D10-typescript-and-vercel-ai-sdk.md`, `D16-languages.md`
- `AGENTS.md` (never a bare model string, AI SDK 7 names), rules 10 and 14
- `00-spec-feedback.md` S22 (truncation suffix and empty answer in streamed mode), S28 (AI SDK 7 names)
## Scope
### In
- `packages/service/prompts/system.md`: front matter `version: system-v1`, body = the markdown block of `docs/05` §1.1 verbatim. Loader: strip front matter, normalise to `\n`, trim the trailing newline; version string exposed for the question log.
- `buildScopeBlock(version, scope)` memoised per `(versionName, scope)`: exact wrappers of §1.2; `## Project` summary from `meta.json` with keys `id`, `title`, `tier`, `commit` (12 chars), `source` only for public; no timestamps; `index.md` embedded as is.
- `instructions = segment1 + "\n\n" + segment2`; `allowSystemInMessages` left at default.
- Provider: `createOpenAICompatible({ name: "askfolio", baseURL, apiKey, includeUsage: true, fetch: resilientFetch, metadataExtractor: openRouterCostExtractor })`, `llm(ASKFOLIO_LLM_MODEL)`.
- Provider options per call: `ASKFOLIO_LLM_PROVIDER_OPTIONS` or the host default, `cache_control: { type: "ephemeral" }` when `ASKFOLIO_LLM_CACHE_CONTROL=auto`, the model starts with `anthropic/` and the integrator did not set it, `session_id` = first 32 hex of SHA-256 of the conversation id when the base URL host is `openrouter.ai`.
- `resilientFetch`: dedicated undici `Agent` (`keepAliveTimeout: 10_000`); one immediate retry on a fresh connection for `ECONNRESET`, `EPIPE`, `UND_ERR_SOCKET`, `UND_ERR_CLOSED`, connect `ETIMEDOUT` before any response byte; wall-clock gap detector (5 s interval, > 30 s gap) recreating the agent and emitting a `resumed` event (a suspended machine resumes with dead sockets). The service's `ConvexStateStore` caller (task 15) now receives `resilientFetch` as its `fetch`, still bounded by `ASKFOLIO_STATE_TIMEOUT_MS` (`docs/05` §8).
- `openRouterCostExtractor`: `usage.cost` from the final body or last stream chunk → `providerMetadata.askfolio.costUsd`; per-call record: input, cache read, cache write, output tokens (`usage.inputTokenDetails.cacheReadTokens` / `cacheWriteTokens`), `costUsd`, `costSource` (`provider` or `configured` via task 15 helper).
- Tool loop, as in `docs/05` §4:
  - `streamText({ model, instructions, messages, tools, toolChoice: "auto", stopWhen: isStepCount(ASKFOLIO_MAX_TOOL_STEPS), maxOutputTokens: ASKFOLIO_MAX_OUTPUT_TOKENS, toolCallConcurrency: 1, prepareStep, maxRetries: ASKFOLIO_LLM_MAX_RETRIES, timeout, abortSignal, providerOptions })`;
  - `timeout`: `stepMs = ASKFOLIO_LLM_TIMEOUT_MS`, `firstChunkMs = 20000`, `chunkMs = 15000`, `totalMs = ASKFOLIO_TURN_TIMEOUT_MS`;
  - `forceAnswerIfNeeded` (as `prepareStep`) returns `toolChoice: "none"` plus the exact `[Runtime] Tool budget reached…` user-role message on the last allowed step or right after `budget_exhausted`;
  - `finishReason: "length"` → deliver with a trailing ` …`;
  - empty final text → the fixed EN/FR sentence of §4, language from the stopword heuristic of §5.6, `finish = 'error'`;
  - no retry once text deltas were emitted; a failing step before any delta is retried as `docs/05` §2.4 allows.
- History: the turns returned by admission (`AdmittedTurn`, task 05) replayed exactly; keep the most recent whole turns fitting `ASKFOLIO_CONVERSATION_CONTEXT_CHARS`.
- Runtime event stream (`AsyncIterable`): `text-delta`, `tool-call` (tool, virtual path), `tool-touch` (from `onTouch`), `step-finish` (usage record), `finish` (final text, finish reason, steps, tool calls). No HTTP or SSE knowledge.
- 402 from the provider → sets the budget provider-402 flag (task 15).
### Out (explicitly deferred to which task)
- Validation layer and rewrite calls: 19. SSE mapping, streaming/buffering decisions, persistence, ledger writes: 20. Job-offer phases: 21.
## Deliverables
- `packages/service/prompts/system.md`
- `packages/service/src/agent/{prompts,scope-block,provider,provider-options,resilient-fetch,cost,loop,history,events,language}.ts`
- `packages/service/test/agent/*.test.ts` (`MockLanguageModelV4` from `ai/test`, `simulateReadableStream` from `ai`)
## Acceptance criteria
1. The body of `prompts/system.md` after loading equals the block of `docs/05` §1.1 byte for byte (test reads the document).
2. Building the request twice for the same scope and history yields byte-identical `instructions` and tool JSON; the scope block contains no date, session id or `builtAt`; a private project's scope block has no `source` line.
3. A mock model that calls tools forever stops at `ASKFOLIO_MAX_TOOL_STEPS` with a text answer; the last step is called with `toolChoice: "none"` and the runtime message.
4. A mock that exhausts the tool byte budget gets `budget_exhausted` and the next step is forced to answer.
5. Provider options: OpenRouter host without overrides sends the default `provider` object and `session_id`; `anthropic/…` model adds `cache_control`; `ASKFOLIO_LLM_CACHE_CONTROL=off` removes it; another host sends `{}` plus integrator fields.
6. `resilientFetch` retries exactly once on a simulated `ECONNRESET` before any byte and never after response bytes.
7. Cost: a final chunk with `usage.cost` yields `costSource: "provider"`; without it the configured prices are applied.
8. No bare model string is passed to any AI SDK function (grep or type-level test).
9. Aborting the signal stops the stream and the event iterator ends with an abort result that still carries usage seen so far.
## Verification
```bash
pnpm --filter @askfolio/service test agent
diff <(sed '1,/^---$/d' packages/service/prompts/system.md) <(awk '/^```markdown$/{f=1;next} f&&/^```$/{exit} f' docs/05-agent-runtime.md) && echo identical
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```
## Notes for the implementer
- S28: `docs/05` flags AI SDK 7 names as checked on 2026-10-20 (`instructions`, `isStepCount`, `toolCallConcurrency`, the `timeout` object, typed tool `context`, `MockLanguageModelV4`, `metadataExtractor`). Pin `ai` and `@ai-sdk/openai-compatible` exactly; verify each name against the installed types; where one is missing, implement the equivalent in application code (for example AbortSignal timers for the `timeout` object) and record it in execution notes.
- The diff command above is a sanity check of the extraction; the authoritative check is acceptance criterion 1.
- Never put variable content before segment 2 (`AGENTS.md` rule 10).
- S22: in streamed mode the ` …` suffix and the empty-answer sentence must also be emitted as `text-delta` events so that `message.text` equals the concatenated deltas (`docs/03` §8.3).
## Execution notes
- `packages/service/prompts/system.md`: front matter `version: system-v1`, body extracted from the `markdown` block of `docs/05` §1.1 (the `.gitkeep` is gone). `src/agent/prompts.ts` loads it (front matter stripped, `\n` line endings, trailing newline trimmed, version from the front matter, S41) and holds `buildInstructions` (`segment1 + "\n\n" + segment2`), the `[Runtime]` note, the ` …` suffix and the EN/FR empty-answer sentences.
- `src/agent/scope-block.ts`: `buildScopeBlock(version, scope)` memoised in `SnapshotVersion.scopeBlockCache`; files opened with `READ_FLAGS` (`O_NOFOLLOW`), `meta.json` checked with `ProjectMetaSchema`, summary `id`, `title`, `tier`, `commit` (12), `source` for public projects with a URL only.
- `src/agent/provider.ts` (`createAgentModel`: one `createOpenAICompatible` instance named `askfolio`, `includeUsage`, `fetch: resilientFetch`, `metadataExtractor: openRouterCostExtractor`, `convertUsage` for cache writes; `llm(ASKFOLIO_LLM_MODEL)`), `provider-options.ts` (integrator fields or the host default, `cache_control` for `anthropic/` with `auto`, `session_id` = 32 hex of SHA-256 on `openrouter.ai`), `cost.ts` (extractor, call records through task 15's `modelCallCost`, estimates from streamed characters), `resilient-fetch.ts` (undici `Agent`, one retry on a fresh connection, gap detector, `resumed`), `history.ts`, `language.ts`, `events.ts` (the typed event union and `TurnResult`), `loop.ts` (`createAgentRuntime`: `buildRequest`, `runTurn` returning an async iterable of events plus its `TurnTrace`).
- The loop calls `trace.startStep()` in `prepareStep` (task 17 requirement, S79 (g)); a two-step mock run asserts `trace.steps > 1`.
- Service wiring: `service.ts` loads the system prompt at startup (fatal when unreadable), creates one `resilientFetch` (stopped at shutdown), passes it to the state wiring, so the Convex HTTP caller now wraps `resilientFetch` instead of the global `fetch` (task 15 placeholder, S76 (h)), and builds the agent runtime (`RunningService.agent`, `resilientFetch`); a provider 402 calls `BudgetMirror.setProviderExhausted`. `StartDeps.agentModel` lets tests plug the mock model.
- `@askfolio/shared` `limits.ts`: `FETCH_KEEP_ALIVE_TIMEOUT_MS`, `FETCH_RESUME_CHECK_INTERVAL_MS`, `FETCH_RESUME_GAP_MS` (S27). The service gained `@ai-sdk/openai-compatible` 3.0.75 (same pin as the CLI) and `undici` 8.12.2 (the version Node 26 bundles), pinned exactly. `toolBudgetsFromConfig` and `llmPricesOf` take the fields they read instead of the whole `ServiceConfig` (same callers).
- AI SDK 7 names checked against the installed `ai` 7.0.148 and `@ai-sdk/openai-compatible` 3.0.75 types (S28): `instructions`, `stopWhen` with `isStepCount`, `toolCallConcurrency`, the `timeout` object (`stepMs`, `firstChunkMs`, `chunkMs`, `totalMs`), typed tool context (`toolsContext`), `prepareStep` returning `toolChoice` and `messages`, `providerOptions`, `metadataExtractor`, `convertUsage`, `MockLanguageModelV4` (`ai/test`) and `simulateReadableStream` all exist; nothing had to be reimplemented in application code. A timeout surfaces as an `abort` stream part with a `TimeoutError` reason, told apart from a visitor abort by the caller's signal.
- No docs change: every choice beyond the documents is in S80. The system prompt is new at `system-v1`; `askfolio eval` does not exist before task 26, so the eval run of `AGENTS.md` step 6 is pending (task 26).

### Decisions and feedback items
- S22 default applied: the ` …` suffix, the empty-answer sentence and the blank line between steps are emitted as `text-delta`, so the final text equals the concatenated deltas. S27 default applied (named constants). S28 default applied (all names present). S41 default applied (front matter authoritative, test against `SYSTEM_PROMPT_VERSION`). S60 default applied (`admitTurn` returns the whole history; the runtime keeps the turns that fit). S76 (h) completed.
- Added S80, sub-questions (a) to (m), defaults applied: (a) finish values; (b) scope-block layout and `source` from `meta.json` `source.url`; (c) no `session_id` without a conversation id; (d) history cut by whole turns, code points; (e) `resilientFetch` details; (f) stopword word split; (g) text of several steps and the empty answer after streamed text; (h) one stream retry before any output, request retries by `maxRetries`; (i) estimated calls; (j) `tool-call` path only inside the view; (k) startup loading of the prompt; (l) `totalMs` covers the tool loop.

### Deviations
- `buildScopeBlock` reads its files synchronously: it keeps the documented signature (`string`), runs once per scope per process and reads small files.
- A stream failure before any output is retried once, not `ASKFOLIO_LLM_MAX_RETRIES` times: the AI SDK's automatic stream retries would also retry after deltas, and its `onError` retry allows one (S80 (h)).

### Verification
- Container: `pnpm --filter @askfolio/service test agent` 8 files, 88 tests; the `diff` of `system.md` against the `docs/05` block prints `identical`; `pnpm lint && pnpm typecheck && pnpm test && pnpm build` pass (shared 276, state 273, cli 495, service 462, widget 1). No live LLM call: the Verification of this task has none.
- Acceptance criteria: 1 (`prompts.test.ts`, reads `docs/05`), 2 (`request.test.ts`: byte-identical `instructions`, messages and tool JSON; segment 1 first for every scope; two turns with different dates, sessions and messages send the same system prompt through the real provider; `scope-block.test.ts`: no date, `builtAt` or private `source`), 3 and 4 (`loop.test.ts`), 5, 7 and 8 (`provider.test.ts`, real provider over a fake endpoint, source scan and type-level check), 6 (`resilient-fetch.test.ts`, real sockets on 127.0.0.1 with `resetAndDestroy`), 9 (`loop.test.ts`, abort with the first step's usage and the interrupted one estimated). `service-wiring.test.ts`: the Convex caller's `fetch` is the service's `resilientFetch`; a 402 makes health report `budget: "exhausted"`.

### Follow-ups
- Task 19: the rewrite call reuses `request.instructions` and `AGENT_TOOLS` with `toolChoice: "none"`; `fixedLanguageOf` picks the refusal language.
- Task 20: map the runtime events to SSE (`tool-call` → `progress`, `tool-touch` → the streaming switch through `onTouch`), write `TurnResult.calls` as ledger rows (`spendRow`, `kind: "agent"`), issue the conversation id before the first turn if it should be sticky (S80 (c)).

### Review
The independent review approved; its live R1 run confirmed that OpenRouter accepts the request shape and that cost and cache tokens are read correctly. Accepted and fixed: (1) `resilientFetch` resends a dead connection only when it failed within `FETCH_RETRY_WINDOW_MS` (2 s, `limits.ts`) of the start of the request, so a request an upstream may already be processing is never sent twice; connect timeouts stay retried (the request was never sent); tests on each side of the window and for a long connect timeout, S80 (m). (2) The Verification command reads `test agent`. (3) `service.ts` builds the scope blocks of `profile`, `all` and every project right after the snapshot loads; a block that cannot be built makes the snapshot invalid at startup (`startup-scope-blocks.test.ts`, S80 (k)). (4) Fix to a task 16a test: the large-replay tests of `test/state/degraded-replay-chunks.test.ts` (every suite that replays a full chunk or more through convex-test) get an explicit 60 s timeout (`LARGE_REPLAY`), since "exactly one chunk's worth of ledger rows replays in one call" passed the 5 s default when every package suite ran in parallel. Baseline re-run twice in the container after the fixes, both green: lint, typecheck, test (shared 276, state 273, cli 495, service 467, widget 1) and build.
