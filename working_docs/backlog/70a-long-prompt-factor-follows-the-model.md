# 70a — The long-prompt factor follows the model: Haiku 5.5's tier is the exception
**Status:** done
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
- 2026-12-09. Implemented (the implementation sub-agent). D37 written first (`docs/decisions/D37-long-prompt-factor-follows-the-model.md`), its index row, and D36's status line "amended by D37". `parseServiceConfig`: in the branch of a model other than the default one, where the unset prices take their fallback, an unset `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR` is set to 1 through the same `anthropicPrices` map (its key type widened to the factor's name); the warning `default_llm_prices` on the Anthropic prices is back to task 68's condition, variables and message, byte for byte. `LIMIT_SPECS` keeps 5, with a comment saying it is Haiku 5.5's and that another model's unset factor is 1. `cost.ts` is unchanged. Documents: `docs/05` §9.1 (the formula's note and the paragraph), `docs/10` §2.2 (the row's default and description), §5 (the P_A note), §6 (the sentence after the example), §7 (the validation rule), `docs/12` §12, `deploy/.env.example` (comment), `deploy/fly.toml.example` (the factor line removed from the Sonnet block, its comment rewritten), `CHANGELOG.md` (the entry of task 70 rewritten under 0.3.0).
  - Choices. (a) The factor's empty value counts as unset, as for the prices (`isUnset`). (b) The task-68 test on the price warning is restored to its original expectation (three prices, no factor). The task-70 tests on the factor's warning are replaced by "no warning names it", over six configurations, plus "another model with its four prices set gives no price warning". (c) Cost tests: the task-70 test "at the default, five times" on Sonnet became "unset with another model, at the configured prices, once", and a test was added for the default model with nothing set at 150 000 tokens (five times). The unknown-provider test now covers both an unset factor with Haiku (5) and with Sonnet (1). (d) The D36 index row and the body of D36 still describe D36 as decided ("default 5 for every model", the warning): decision records are not edited, and the index rows of other amended decisions (D2, D19) were left as they were. Only D36's status line changed. The supervisor may want a pointer in that row.
  - Verification: `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'`, exit 0. Tests: shared 417 passed (18 files), state 328 (10), widget 458 (33), cli 916 (38), service 998 (71). No provider was called; nothing committed, pushed or deployed.
- 2026-12-09, the supervised loop and its end (supervisor: Claude Fable 5.2; implementation sub-agent: Claude Opus 5.5, effort medium, in the session that implemented task 70; independent reviewer: GPT 6.2 sol, effort xhigh, in the session that reviewed task 70).
  - *The reviewer's pass*: the rule, the absence of a warning on the factor and the restored warning on the prices found right by reading (its sandbox could not run the container); two small findings, corrected by the supervisor: `docs/12` section 12 no longer says that the calls of another model with unset prices are over-counted, since the defaults of `ASKFOLIO_LLM_PRICE_*` are below the prices of a model such as Claude Sonnet 5.5; the test of the warning on the prices also asserts its message.
  - *Rung 1*: 1 pass of 2, 0 failure of 2; no finding went back to the implementer.
  - *The supervisor's own review* of the change: nothing to correct. The row of D36 in the index keeps its text, as the rows of the other amended decisions do.
  - *Verification after the corrections*: `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'`: exit 0; shared 417, state 328, widget 458, CLI 916, service 998 tests passed.
  - *Noted, not this task*: the defaults of `ASKFOLIO_LLM_PRICE_*` are called pessimistic in the documents and are below the prices of the dearer Anthropic models; the startup warning names the unset prices, and the owner's deployment sets them.
- 2026-12-10. Pushed to production and released as 0.3.0 with tasks 68, 69 and 70 (the note of that day in task 68).
