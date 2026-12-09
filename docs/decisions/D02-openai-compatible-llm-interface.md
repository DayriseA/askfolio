# D2 — OpenAI-compatible LLM interface; the provider is configuration

- **Status:** accepted, amended by D34 (a native Anthropic provider and an ordered failover)
- **Date:** 2026-10-19

## Context

Model choice, hosting provider, API key, budget, data-protection posture, fallback model and comparative benchmarking are calibration settings that will change over the life of a deployment; they are not design. Research report 05 compared DeepSeek V4.1 Flash 1017, current OpenAI, Gemini, Mistral, GLM and Claude Haiku 5.5 models, and found that at about 300 conversations a month the price does not discriminate (roughly 2 to 12 USD a month depending on the model). It also corrected an earlier claim: OpenRouter passes provider prompt caching through, so routing through it does not multiply cost. Nearly every provider and router exposes an OpenAI-compatible chat completions API with tool calling.

## Decision

The main agent and the CLI's card generation talk to the LLM through an OpenAI-compatible API. Base URL, API key and model are configuration (`ASKFOLIO_LLM_BASE_URL`, `ASKFOLIO_LLM_API_KEY`, `ASKFOLIO_LLM_MODEL`). The default is OpenRouter with `deepseek/deepseek-v4.1-flash-1017`. The code only has to make these settings configurable; it does not embed a provider choice. Provider-specific prompt-cache markers, where a provider needs them, are passed through provider options without changing the prompt layout. In code, this interface is one explicit `@ai-sdk/openai-compatible` provider instance of the Vercel AI SDK (D10); the OpenRouter-specific provider package is optional and not the default, and a bare model string is never used.

## Consequences

### Positive

- Switching model or provider is a configuration change and a redeploy, with no code change.
- An owner can pick a provider for its data policy, price or quality.
- The prompt layout (stable common block first, then the scope block) benefits from caching on every major provider: automatic prefix caching on DeepSeek and OpenAI, explicit markers on Anthropic, a key on Mistral.

### Negative

- Only features available through the OpenAI-compatible surface can be relied on; provider-specific capabilities are out of reach unless passed as options.
- Tool-calling quality and quirks vary by provider and model; a bad configuration degrades answers silently.
- The provider sees every snapshot file the agent reads; the owner must choose the provider and its data policy accordingly.

### Follow-ups

- The judge is excluded from this flexibility (D11, D14).
- `docs/10-configuration-reference.md` documents the LLM variables; `docs/05-agent-runtime.md` documents cache handling and cost accounting per provider.
- The evaluation command (D8) is the tool for comparing models before switching.
