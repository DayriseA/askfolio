# 14 — Agent runtime: prompt, LLM client, tool loop
**Status:** todo
**Depends on:** 13
**Human required:** no
**Size:** M
## Goal
The service can run one agent turn independently of HTTP: it assembles the byte-stable prompt (segment 1 `system.md`, segment 2 scope block, then the conversation), calls the model through one explicit `@ai-sdk/openai-compatible` provider instance with provider options, resilient fetch, cost extraction and timeouts, runs the bounded tool loop with forced answers, and emits a typed stream of runtime events (text deltas, tool calls, step and usage records, final text) that tasks 15-17 consume. Tested with `MockLanguageModelV4` only.
## Governing documents
- `docs/05-agent-runtime.md` §1 (prompt assembly, `system.md` text, scope block, byte stability, cache control), §2 (provider, options, usage and cost, retries and timeouts, tests), §4 (tool loop), §8 (intro: the state store's `fetch` wraps `resilientFetch`), §8.1 (history replay cap), §9.1 (per-call cost)
- `docs/02-architecture.md` §8 (prompt layout, language)
- `docs/decisions/D02-…`, `D10-typescript-and-vercel-ai-sdk.md`, `D16-languages.md`
- `AGENTS.md` (never a bare model string, AI SDK 7 names), rules 10 and 14
- `00-spec-feedback.md` S22 (truncation suffix and empty answer in streamed mode), S28 (AI SDK 7 names), S35 (superseded by D22; the gap detector stays for the HTTP agent)
## Scope
### In
- `packages/service/prompts/system.md`: front matter `version: system-v1`, body = the markdown block of `docs/05` §1.1 verbatim. Loader: strip front matter, normalise to `\n`, trim the trailing newline; version string exposed for the question log.
- `buildScopeBlock(version, scope)` memoised per `(versionName, scope)`: exact wrappers of §1.2; `## Project` summary from `meta.json` with keys `id`, `title`, `tier`, `commit` (12 chars), `source` only for public; no timestamps; `index.md` embedded as is.
- `instructions = segment1 + "\n\n" + segment2`; `allowSystemInMessages` left at default.
- Provider: `createOpenAICompatible({ name: "askfolio", baseURL, apiKey, includeUsage: true, fetch: resilientFetch, metadataExtractor: openRouterCostExtractor })`, `llm(ASKFOLIO_LLM_MODEL)`.
- Provider options per call: `ASKFOLIO_LLM_PROVIDER_OPTIONS` or the host default, `cache_control: { type: "ephemeral" }` when `ASKFOLIO_LLM_CACHE_CONTROL=auto`, the model starts with `anthropic/` and the integrator did not set it, `session_id` = first 32 hex of SHA-256 of the conversation id when the base URL host is `openrouter.ai`.
- `resilientFetch`: dedicated undici `Agent` (`keepAliveTimeout: 10_000`); one immediate retry on a fresh connection for `ECONNRESET`, `EPIPE`, `UND_ERR_SOCKET`, `UND_ERR_CLOSED`, connect `ETIMEDOUT` before any response byte; wall-clock gap detector (5 s interval, > 30 s gap) recreating the agent and emitting a `resumed` event (a suspended machine resumes with dead sockets). The service's `ConvexStateStore` caller (task 12) now receives `resilientFetch` as its `fetch`, still bounded by `ASKFOLIO_STATE_TIMEOUT_MS` (`docs/05` §8).
- `openRouterCostExtractor`: `usage.cost` from the final body or last stream chunk → `providerMetadata.askfolio.costUsd`; per-call record: input, cache read, cache write, output tokens (`usage.inputTokenDetails.cacheReadTokens` / `cacheWriteTokens`), `costUsd`, `costSource` (`provider` or `configured` via task 12 helper).
- Tool loop, as in `docs/05` §4:
  - `streamText({ model, instructions, messages, tools, toolChoice: "auto", stopWhen: isStepCount(ASKFOLIO_MAX_TOOL_STEPS), maxOutputTokens: ASKFOLIO_MAX_OUTPUT_TOKENS, toolCallConcurrency: 1, prepareStep, maxRetries: ASKFOLIO_LLM_MAX_RETRIES, timeout, abortSignal, providerOptions })`;
  - `timeout`: `stepMs = ASKFOLIO_LLM_TIMEOUT_MS`, `firstChunkMs = 20000`, `chunkMs = 15000`, `totalMs = ASKFOLIO_TURN_TIMEOUT_MS`;
  - `forceAnswerIfNeeded` (as `prepareStep`) returns `toolChoice: "none"` plus the exact `[Runtime] Tool budget reached…` user-role message on the last allowed step or right after `budget_exhausted`;
  - `finishReason: "length"` → deliver with a trailing ` …`;
  - empty final text → the fixed EN/FR sentence of §4, language from the stopword heuristic of §5.6, `finish = 'error'`;
  - no retry once text deltas were emitted; a failing step before any delta is retried as `docs/05` §2.4 allows.
- History: the turns returned by admission (`AdmittedTurn`, task 04a) replayed exactly; keep the most recent whole turns fitting `ASKFOLIO_CONVERSATION_CONTEXT_CHARS`.
- Runtime event stream (`AsyncIterable`): `text-delta`, `tool-call` (tool, virtual path), `tool-touch` (from `onTouch`), `step-finish` (usage record), `finish` (final text, finish reason, steps, tool calls). No HTTP or SSE knowledge.
- 402 from the provider → sets the budget provider-402 flag (task 12).
### Out (explicitly deferred to which task)
- Validation layer and rewrite calls: 15. SSE mapping, streaming/buffering decisions, persistence, ledger writes: 16. Job-offer phases: 17.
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
pnpm --filter @askfolio/service test -- agent
diff <(sed '1,/^---$/d' packages/service/prompts/system.md) <(awk '/^```markdown$/{f=1;next} f&&/^```$/{exit} f' docs/05-agent-runtime.md) && echo identical
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```
## Notes for the implementer
- S28: `docs/05` flags AI SDK 7 names as checked on 2026-10-20 (`instructions`, `isStepCount`, `toolCallConcurrency`, the `timeout` object, typed tool `context`, `MockLanguageModelV4`, `metadataExtractor`). Pin `ai` and `@ai-sdk/openai-compatible` exactly; verify each name against the installed types; where one is missing, implement the equivalent in application code (for example AbortSignal timers for the `timeout` object) and record it in execution notes.
- The diff command above is a sanity check of the extraction; the authoritative check is acceptance criterion 1.
- Never put variable content before segment 2 (`AGENTS.md` rule 10).
- S22: in streamed mode the ` …` suffix and the empty-answer sentence must also be emitted as `text-delta` events so that `message.text` equals the concatenated deltas (`docs/03` §8.3).
## Execution notes
