# D3 — LLM providers: configuration, ordered failover, pricing

- **Status:** accepted
- **Date:** 2026-10-19

## Context

Model, hosting provider, API key, budget, data-protection posture and fallback are calibration settings that change over the life of a deployment; they are not design. At about 300 conversations a month, price does not discriminate between current models (roughly 2 to 12 USD a month), and routers such as OpenRouter pass provider prompt caching through. Nearly every provider and router exposes an OpenAI-compatible chat completions API with tool calling.

That interface does not serve every provider well. Anthropic's own OpenAI-compatible endpoint is not meant for production, ignores `cache_control` and the effort setting, and reports no cached-token counts; Claude models cache only with explicit markers, refuse sampling parameters with thinking on, and report tokens but no cost. An operator may also want two providers, one as the fallback of the other, and AI SDK 7 has no failover primitive.

Rejected alternatives:

- **Anthropic through its OpenAI-compatible endpoint**: not production-ready, no caching, no cached-token counts.
- **One router holding every key** (OpenRouter with the operator's Anthropic key and a `models` array): the key would live at the router, the fallback on an exhausted credit balance is undocumented, and it does nothing when the router itself is down. An operator may still configure it.
- **Managed agent platforms or an agent SDK**: the loop, the tools and the prompt's bytes would leave the service (`AGENTS.md` rules 2 to 4 and 10).
- **Community failover packages**: shared mutable state between concurrent calls, possible replay of content, no knowledge of the service's exhaustion state.
- **A ledger and a set of ceilings per provider**: new counters in the state store, and a visitor's share that no longer means one thing.
- **A table of models and their price lists in the code**: the model is configuration (rule 14), and a price list in the code goes stale.

## Decision

- **The provider is configuration.** The agent talks to one or two providers, in the order of `ASKFOLIO_LLM_PROVIDERS`:
  - `openai-compatible`: any OpenAI-compatible endpoint, through one explicit `@ai-sdk/openai-compatible` instance configured by `ASKFOLIO_LLM_BASE_URL`, `ASKFOLIO_LLM_API_KEY` and `ASKFOLIO_LLM_MODEL`;
  - `anthropic`: Anthropic's Messages API, through one explicit `@ai-sdk/anthropic` instance configured by `ASKFOLIO_ANTHROPIC_*`.
- **The default** is one provider, OpenAI-compatible: OpenRouter with `deepseek/deepseek-v4.1-flash-1017`. An operator without Anthropic configures nothing for it.
- **Explicit instances only** (D2): never a bare model id. The three `@ai-sdk` packages are pinned exactly and move together. The OpenRouter-specific provider package is optional and not the default.
- **The request per provider.** The prompt layout (stable segment 1, then the scope block) is the same for both. The Anthropic provider receives system blocks with cache breakpoints, adaptive thinking with its display omitted, the configured effort, and no sampling parameter; the OpenAI-compatible provider receives one system string. Rule 10 holds for both.
- **Ordered failover.** Every model call goes to the first provider of the order that can serve it, and to the next one when the first fails before its first content part, never after an abort. A `LanguageModelV4` of the repository's own does it. A provider out of credits is skipped until 00:00 UTC; one that is down is tried last for a minute. `budget_exhausted` is reported only once every listed provider is exhausted.
- **One ledger, one set of ceilings.** Every call is recorded at its real cost. An Anthropic call counts against the daily budget and the visitor's ceiling at its cost times `ASKFOLIO_ANTHROPIC_BUDGET_WEIGHT` (default 1). A visitor has one ceiling and one share whatever provider served them. The backstop outside the code is one per provider: the key's daily limit at a router, the included credits at Anthropic with auto-reload off (D9).
- **Pricing of an Anthropic call.** Anthropic reports no cost, so a call is priced from its usage and four configured prices, `ASKFOLIO_ANTHROPIC_PRICE_*`. Their defaults are the list prices of the default model, Claude Sonnet 5.5, and apply only while that model is configured; with another model an unset price takes the pessimistic default of the matching `ASKFOLIO_LLM_PRICE_*`, with the startup warning `default_llm_prices`.
- **The long-prompt tier.** A call whose prompt (input, cache reads and cache writes) exceeds 100,000 tokens, a constant of `@askfolio/shared`, costs `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR` times the configured prices, the whole call. Unset, the factor is 1 whatever the model: the default model has no such tier, and of Anthropic's current models only Claude Haiku 5.5 has one (5), which its operator sets. Set, it is taken as it is (at least 1).
- **The default Anthropic model is Claude Sonnet 5.5 at effort `high`.** The first default, Claude Haiku 5.5 at the API's default effort (`medium`), did not answer well enough in the owner's production; a default is what the repository recommends to an operator who enables Anthropic. Measured on 2026-12-16: about 0.02 USD for a simple question, 0.10 USD for a demanding one (0.26 USD at most) and 0.16 to 0.25 USD for a job-offer analysis, below the net of one question (0.50 USD). `ASKFOLIO_ANTHROPIC_EFFORT` is always sent; an operator sets `medium` for the API's default.
- **Not covered by this flexibility**: the judge, fixed on its own key (D8), and the API grader of `askfolio eval`, which uses `ASKFOLIO_LLM_*` (D10).

## Consequences

### Positive

- Switching model or provider is a configuration change and a redeploy.
- An owner picks a provider for its data policy, price or quality, and can spend credits they already have, with another provider as the fallback in either order.
- A provider that is down or out of credits does not stop the service while the other one can answer.
- The prompt layout benefits from caching on every major provider.

### Negative

- Tool-calling quality varies by provider and model; a bad configuration degrades answers silently. The evaluation (D10) is the tool for comparing models before switching.
- The provider sees every snapshot file the agent reads. Listing a provider, even as the fallback, means accepting its data policy and inference regions; an operator who cannot accept them does not list it.
- No program can read Anthropic's remaining balance: an exhausted Anthropic provider costs one refused call per UTC day until the credits come back.
- A silent main provider in a single non-streamed call (the rewrite, job-offer phases A and C) is bounded by the call's timeout, without failing over.
- A later Anthropic model with a long-prompt tier is under-counted above the threshold until its operator sets the factor; that operator already reads the model's price list to set the four prices.

`docs/05-agent-runtime.md` sections 1.4, 2 and 9 and `docs/10-configuration-reference.md` section 2.2 hold the contract.
