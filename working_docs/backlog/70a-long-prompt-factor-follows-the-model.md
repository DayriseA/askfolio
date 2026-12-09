# 70a — The long-prompt factor follows the model: Haiku 5.5's tier is the exception
**Status:** in-progress
**Depends on:** 70
**Human required:** no (the owner's correction of 2026-12-09, the day task 70 was merged; no production push in this task)
**Size:** S
## Goal
Task 70 made the long-prompt factor of an Anthropic model configuration, with a default of 5 for every model and a startup warning when another model leaves it unset. The owner's remark the same day: Claude Haiku 5.5 is the exception, and that default makes the exception the rule. Anthropic's pricing page says so in as many words: later models "except Claude Haiku 5.5" are billed at standard pricing across the full window.

After this task the factor's default follows the model, as the four prices already do: 5 while the model is the default one, Claude Haiku 5.5, whose price list has the tier; 1 with any other model. An operator who configures Claude Sonnet 5.5 sets its four prices and nothing more.

## The owner's decision (2026-12-09)
1. **`ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR` unset means the model's own**: 5 with the default model (Claude Haiku 5.5), 1 with any other `ASKFOLIO_ANTHROPIC_MODEL`. Set, it is taken as it is, whatever the model (at least 1).
2. **No warning on the factor.** The warning `default_llm_prices` goes back to what it was before task 70: the four prices of a model other than the default one, when one is unset. A factor of 1 is the price list of every other model known today, not a fallback to warn about.
3. **What this gives up, accepted by the owner:** a later model with a long-prompt tier is under-counted above the threshold until its operator sets the factor. That operator already has to state the model's four prices from its price list, where a tier is written.
4. The variable, its range and the threshold of task 70 stay. The call whose provider is unknown keeps its rule with the factor in force.

## Governing documents
`AGENTS.md`; `docs/decisions/D36-anthropic-long-prompt-price-is-configuration.md`; `docs/05-agent-runtime.md` section 9.1; `docs/10-configuration-reference.md` sections 2.2, 5, 6 and 7; `docs/12-operator-guide.md` section 12; `working_docs/backlog/70-anthropic-long-prompt-factor.md`.

## Scope
### In
- **A decision record, D37**, first, short: it amends D36 on its second and third points (the default for a model other than the default one, and the warning). D36 gets only its status line; index row.
- **Shared.** `parseServiceConfig`: the factor of a model other than the default one, when unset, is 1 (the same place and the same way as the fallback of the four prices); the warning of task 70 on the factor is removed, and the warning on the prices is again the one of task 68, message and variables. `LIMIT_SPECS` keeps the default of the default model, 5, and its comment says whose it is.
- **Documents.** Every place task 70 wrote the default "5 for every model" or the warning on the factor: `docs/05` section 9.1, `docs/10` sections 2.2, 5, 6 and 7, `docs/12` section 12, `deploy/.env.example`, `deploy/fly.toml.example` (the commented block of Sonnet 5.5 no longer needs the factor line), `CHANGELOG.md` under `## 0.3.0` (the entry of task 70 is rewritten, since 0.3.0 is not released).
- **Tests.** Configuration: unset with the default model gives 5; unset with another model gives 1; set is taken as it is with either model; no warning names the factor in any case; the warning on the four prices as before task 70. Cost: with `ASKFOLIO_ANTHROPIC_MODEL=claude-sonnet-5-5`, its prices and no factor, a call of 150 000 prompt tokens is recorded once at the configured prices; with the default model and nothing set, five times, as before.

### Out
- The threshold, the variable's name and range, and everything else of task 70.
- The owner's `fly.toml` and the production push: with the owner.

## Acceptance criteria
1. With nothing set (the default model), every recorded cost is what it was before task 70 and after it.
2. With another model and the factor unset, a call above the threshold is recorded at the configured prices, once; with the factor set, at that multiple.
3. No startup warning names the factor; the warning on unset prices of another model is the one of task 68.
4. No document says the default is 5 for every model or describes a warning on the factor; D37 is in the index and D36 carries its status line.
5. `pnpm lint && pnpm typecheck && pnpm test && pnpm build` pass.

## Verification
- `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'`: exit 0.
- No paid call.

## Notes for the implementer
- Keep it the size of the correction. Publish nothing, push nothing, deploy nothing; no paid run; do not read `.env` or `.env.backlog`.

## Execution notes
- 2026-12-09. Task written by the supervisor from the owner's remark on the design of task 70, the same day: the supervisor had chosen a default of 5 for every model so that an unknown price list is never under-counted; the owner's reading is that the tier is one model's exception and the default must say so.
