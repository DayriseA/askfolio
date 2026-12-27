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
- **`deepseek/deepseek-v4.1-flash-1214` is verified too, and is not the default.** An operator sets it with `ASKFOLIO_LLM_MODEL`. It was compared with the default model on the owner's snapshot, one project made `private` for the run (2026-12-27): each model alone behind OpenRouter with the owner's routing options, at the reasoning effort the model defaults to (`high`), one run of the built-in evaluation set each, graded by the same grader. It passed 60 of 60 cases against 59 of 60, in 330 s against 347 s, and no turn failed in 100 turns of either model. A simple question took 1.9 s against 1.8 s (median of 4), a question that reads code 4.8 s against 5.0 s, and a job-offer analysis 44.5 s against 35.9 s (median of 5). It reads fewer files for the same answers (114 tool calls against 179 over the evaluation set), and OpenRouter lists it cheaper (0.02 and 0.10 USD per million input and output tokens against 0.04 and 0.30). The same comparison eleven days earlier, when fewer endpoints served the model, took it 1.7 times as long as the default model (471 s against 282 s for the evaluation set): speed depends on the endpoints of the day, so measure again before relying on these figures. A lower effort is not verified: OpenRouter lists no `medium` level for the model, and at `low` it asked the visitor which projects to compare where, at `high`, it chose two and read their code.
- **Explicit instances only** (D2): never a bare model id. The three `@ai-sdk` packages are pinned exactly and move together. The OpenRouter-specific provider package is optional and not the default.
- **The request per provider.** The prompt layout (stable segment 1, then the scope block) is the same for both. The Anthropic provider receives system blocks with cache breakpoints, adaptive thinking with its display omitted, the configured effort, and no sampling parameter; the OpenAI-compatible provider receives one system string. Rule 10 holds for both.
- **Ordered failover.** Every model call goes to the first provider of the order that can serve it, and to the next one when the first fails before its first content part, never after an abort. A `LanguageModelV4` of the repository's own does it. A provider out of credits is skipped until 00:00 UTC; one that is down is tried last for a minute. `budget_exhausted` is reported only once every listed provider is exhausted.
- **One ledger, one set of ceilings.** Every call is recorded at its real cost. An Anthropic call counts against the daily budget and the visitor's ceiling at its cost times `ASKFOLIO_ANTHROPIC_BUDGET_WEIGHT` (default 1). A visitor has one ceiling and one share whatever provider served them. The backstop outside the code is one per provider: the key's daily limit at a router, the included credits at Anthropic with auto-reload off (D9).
- **Pricing of an Anthropic call.** Anthropic reports no cost, so a call is priced from its usage and four configured prices, `ASKFOLIO_ANTHROPIC_PRICE_*`. Their defaults are the list prices of the default model, Claude Sonnet 5.6, and apply only while that model is configured; with another model an unset price takes the pessimistic default of the matching `ASKFOLIO_LLM_PRICE_*`, with the startup warning `default_llm_prices`.
- **The long-prompt tier.** A call whose prompt (input, cache reads and cache writes) exceeds 100,000 tokens, a constant of `@askfolio/shared`, costs `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR` times the configured prices, the whole call. Unset, the factor is 1 whatever the model: the default model has no such tier, and of Anthropic's current models only Claude Haiku 5.5 has one (5), which its operator sets. Set, it is taken as it is (at least 1).
- **The default Anthropic model is Claude Sonnet 5.6 at effort `medium`.** A default is what the repository recommends to an operator who enables Anthropic. The first default, Claude Haiku 5.5 at the API's default effort (`medium`), did not answer well enough in the owner's production; the second, Claude Sonnet 5.5 at effort `high`, did. Claude Sonnet 5.6 replaced it after a comparison on the owner's snapshot (2026-12-23): 20 questions, 21 answers, ranked blind by a separate agent that checked their facts in the snapshot. At effort `medium`, Claude Sonnet 5.6 was ranked above Claude Sonnet 5.5 at `high` on 13 of the 21 answers and last on 5 against 13, with one factual error against three, in the same time (261 s against 283 s for the 20 questions) and for about a fifth more (1.78 against 1.50 USD). At effort `high` it ranked about as `medium` does (first on 8 answers each) for 60 % more time and 28 % more cost (416 s, 2.28 USD), and its job-offer report reached the output cap of phase C in one run of two, which the length retry absorbed. Both efforts passed the built-in evaluation set on that snapshot, which has no `private` project (22 of 22 at `high`, 21 of 22 at `medium`). Measured at `medium`: 0.01 to 0.02 USD for a simple question, 0.17 USD on average for a demanding one that reads many files, and 0.10 to 0.34 USD for a job-offer analysis, about twice Claude Sonnet 5.5's on the same offer and below the net of one question (0.50 USD). `ASKFOLIO_ANTHROPIC_EFFORT` is always sent; `medium` is also what the API applies when none is.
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
