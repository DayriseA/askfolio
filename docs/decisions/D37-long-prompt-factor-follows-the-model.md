# D37 — The long-prompt factor follows the model

- **Status:** accepted
- **Date:** 2026-12-09
- **Amends:** D36 (its second and third points: the default for a model other than the default one, and the warning on the factor)

## Context

D36 made the long-prompt factor of an Anthropic model configuration, `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR`, with a default of 5 for every model and the startup warning `default_llm_prices` when a model other than the default one leaves it unset. The aim was that an unknown price list is never under-counted.

The owner's reading, the same day: the tier is one model's exception, not the rule. Claude Haiku 5.5, the default model, bills a prompt above 100 000 tokens at five times its prices; Anthropic's pricing page says that the later models "except Claude Haiku 5.5" are billed at standard pricing across their whole context window. A default of 5 for every model makes the exception the rule, and warns an operator of Claude Sonnet 5.5 about a factor whose right value is the one they would expect without setting anything.

## Decision

- **Unset, the factor is the model's own**: 5 while `ASKFOLIO_ANTHROPIC_MODEL` is the default model, Claude Haiku 5.5; 1 with any other model. This is the rule the four prices already follow (D34): the default model's price list is the default only while the model is the default one. Set, the factor is taken as it is, whatever the model.
- **No warning on the factor.** `default_llm_prices` names, as before D36, the unset `ASKFOLIO_ANTHROPIC_PRICE_*` of a model other than the default one when `anthropic` is listed.
- The variable, its range (at least 1), the fixed threshold and the rule of a call whose provider is unknown stay those of D36.

## Consequences

### Positive

- An operator of a model without a long-prompt tier, every Anthropic model known today but Haiku 5.5, sets its four prices and nothing more, and its calls are recorded and counted at what they are billed.
- Nothing changes for a deployment on the default model.

### Negative

- Accepted by the owner: a later model with a long-prompt tier is under-counted above the threshold until its operator sets the factor. That operator already reads the model's price list to set its four prices, and a tier is written there.

### Follow-ups

- `docs/05-agent-runtime.md` section 9.1, `docs/10-configuration-reference.md` sections 2.2, 5, 6 and 7, `docs/12-operator-guide.md` section 12, `deploy/.env.example`, `deploy/fly.toml.example`, `CHANGELOG.md`. D36 gets only its status line.
