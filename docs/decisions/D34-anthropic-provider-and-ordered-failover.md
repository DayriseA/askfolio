# D34 — A native Anthropic provider and an ordered failover

- **Status:** accepted, amended by D36 (the long-prompt price of an Anthropic model is configuration)
- **Date:** 2026-12-09
- **Amends:** D2 (the interface is no longer only OpenAI-compatible)

## Context

D2 made the agent's provider configuration behind one OpenAI-compatible interface. In December 2026 the owner's Claude Max plan started to add 100 USD of API credits a month to their Anthropic Console organisation, usable with an ordinary Console API key against `api.anthropic.com` under the Commercial Terms. The owner wants the service to spend them, with Claude Haiku 5.5 as the main model and the present OpenAI-compatible endpoint (OpenRouter) as the fallback when Anthropic is unavailable or its credits are spent; another operator may want the opposite order, or one provider alone.

An OpenAI-compatible interface cannot do it well. Anthropic's OpenAI-compatible endpoint is not production-ready by Anthropic's own account, ignores `cache_control` and the effort, and returns no cached-token counts. Haiku 5.5 caches only with explicit markers, refuses sampling parameters with thinking on, and returns token counts but no cost. AI SDK 7 has no failover primitive. The research behind this record, and the owner's twelve decisions, are in task 68.

## Decision

- **Two provider kinds.** The agent talks to one or two providers, in the order of `ASKFOLIO_LLM_PROVIDERS`: `openai-compatible`, through one explicit `@ai-sdk/openai-compatible` instance configured by `ASKFOLIO_LLM_*` (D2, unchanged), and `anthropic`, Anthropic's Messages API through one explicit `@ai-sdk/anthropic` instance configured by `ASKFOLIO_ANTHROPIC_*`. Always explicit instances, never a bare model id. The three `@ai-sdk` packages are pinned exactly and move together.
- **The default does not change**: one provider, OpenAI-compatible, OpenRouter with DeepSeek, and with it every request byte for byte what it was. An operator without Anthropic credits configures nothing new.
- **An ordered failover.** Every model call (the tool loop of chat and of job-offer phase B, the rewrite, job-offer phases A and C) goes to the first provider of the order that can serve it, and to the next one when the first fails before its first content part, except after an abort. A model of the repository's own, a `LanguageModelV4` over the listed providers, does it (`docs/05-agent-runtime.md` section 2.6). Each provider has a state in memory: exhausted until 00:00 UTC, down for a minute, or nothing. `budget_exhausted` is reported only once every listed provider is exhausted.
- **The request per provider.** The Anthropic provider receives the instructions as system blocks with two cache breakpoints, the API's automatic caching, adaptive thinking with its display omitted, the configured effort or none, and no sampling parameter; the OpenAI-compatible provider receives the one system string of before. Rule 10 holds for both.
- **One ledger, one set of ceilings.** An Anthropic call is priced from its usage and the configured prices, five times above Anthropic's long-prompt threshold. What it counts against the daily budget and the visitor's ceiling is its cost times `ASKFOLIO_ANTHROPIC_BUDGET_WEIGHT` (default 1); the recorded cost and the spend net of a turn stay real. A visitor has one ceiling and one share whatever provider served them. The backstop outside the code is one per provider: the key's daily limit at OpenRouter, the included credits themselves at Anthropic, with auto-reload off.

## What does not change

- The judge (D14): fixed, no fallback, on its own key.
- The graders of `askfolio eval` (D33): the API grader stays on `ASKFOLIO_LLM_*`.
- The system prompt, the job-offer prompts, the rubric, the tools.

## Rejected alternatives

- **Anthropic's OpenAI-compatible endpoint**, with a base URL change only: not production-ready, ignores caching and effort, reports no cached tokens.
- **OpenRouter alone**, with the owner's Anthropic key stored there (BYOK) and a `models` array: the default privacy options remove Anthropic's own endpoint, whether Anthropic's "credit balance too low" makes OpenRouter fall back is undocumented, the key would live at OpenRouter, and it does nothing when OpenRouter itself is down or its key spent. An operator may still configure it.
- **Managed Agents or the Agent SDK**: the loop, the tools and the prompt's bytes would leave the service (rules 2 to 4, 10).
- **Community failover packages**: `ai-fallback` shares mutable state between concurrent calls and can replay content; `ai-retry` knows nothing of the service's exhaustion state.
- **A second ledger and a second pair of ceilings per provider**: new counters in the state store, and a visitor's share and `near_limit` that no longer mean one thing.

## Consequences

### Positive

- The owner's included credits pay for the assistant, with the other provider as the fallback in either order.
- A provider that is down or out of credits no longer stops the service while the other one can answer.

### Negative

- No EU inference at Anthropic (`global` or `us` only), accepted by the owner. Listing Anthropic, first or as the fallback, means accepting its inference regions: a failover sends the prompt and the tool results to it whatever its place in the order. An operator who cannot accept them does not list it.
- No program can read Anthropic's remaining balance: an exhausted Anthropic provider costs one refused call per UTC day until the credits come back.
- A silent main provider in a single call of `generateText` (the rewrite, job-offer phases A and C) is bounded by the call's timeout, without failing over.

### Follow-ups

- `docs/02-architecture.md`, `docs/05-agent-runtime.md` sections 1.4, 2, 9, `docs/06-security-and-abuse.md` section 4.1, `docs/10-configuration-reference.md`, `docs/12-operator-guide.md`, `AGENTS.md` ("LLM provider"). D2 gets only its status line.
- The owner's deployment and the comparison of Haiku 5.5 with the present model by `askfolio eval`, after the merge.
