# D36 — The long-prompt price of an Anthropic model is configuration

- **Status:** accepted, amended by D37 (the long-prompt factor follows the model)
- **Date:** 2026-12-09
- **Amends:** D34 (its line "five times above Anthropic's long-prompt threshold")

## Context

D34 prices an Anthropic call from its usage and the configured prices, five times above a prompt of 100 000 tokens, whatever the model. That is the price list of Claude Haiku 5.5, the default model, and of no other model an operator may configure: Claude Sonnet 5.5, for one, has one rate for its whole context window. With `ASKFOLIO_ANTHROPIC_MODEL=claude-sonnet-5-5`, a call above the threshold was recorded at five times what Anthropic bills: the ledger, the question log and the logs showed five times the real cost, the daily budget and the visitor's ceiling counted it five times, and the spend net of a turn (`ASKFOLIO_MAX_TURN_COST_USD`) cut the investigation five times too early. It erred on the dear side, so nothing was under-counted (`AGENTS.md` rule 12), but the record and the cut were wrong. The comparison of models of 2026-12-09 (task 70) found the tier real for Haiku 5.5 and absent from Sonnet 5.5's price list.

The four prices are already configuration, with Haiku 5.5's list prices as defaults only while the model is the default one. The long-prompt factor is part of the same price list.

Rejected alternatives:

- **No tier for a model other than the default one.** It would under-count a model that has one, on the operator's silence.
- **A table of models and their price lists in the code.** The model is configuration (rule 14), and a price list in the code goes stale.
- **A configurable threshold as well.** No model in view needs one; a model with a tier at another threshold is over-counted between the two, on the dear side. A later decision if one is met.

## Decision

- **One variable, `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR`**, a decimal of at least 1, default 5: what an Anthropic call whose prompt (input, cache reads and cache writes) exceeds 100 000 tokens costs, as a multiple of the configured prices, the whole call. `1` says the model has no such tier. The threshold stays a constant of `@askfolio/shared`.
- **The default is 5 for every model.** A model whose price list is not stated is over-counted, never under-counted, as its four prices already fall back to the pessimistic ones. The operator of another model states its price list: the four prices and the factor.
- **A startup warning**, `default_llm_prices`, when `anthropic` is listed, the model is not the default one and the factor is unset; it names the variable, and one warning carries the unset prices and the factor together.
- **A call whose provider is unknown** keeps its rule (`docs/05-agent-runtime.md` section 9.1), with the configured factor in place of the constant when Anthropic is listed.

## Consequences

### Positive

- A deployment on a model without a long-prompt tier records, counts and cuts at what it is billed, by setting one variable.
- Nothing changes for a deployment that sets nothing: every recorded cost and every counted amount stays what it was.

### Negative

- One more variable for the operator of a model other than the default one, and a warning until it is set.

### Follow-ups

- `docs/05-agent-runtime.md` section 9.1, `docs/10-configuration-reference.md` sections 2.2, 5 and 7, `docs/12-operator-guide.md` section 12, `deploy/.env.example`, `deploy/fly.toml.example`, `CHANGELOG.md`. D34 gets only its status line.
