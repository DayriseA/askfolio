# 70 — The long-prompt price of an Anthropic model is configuration
**Status:** done
**Depends on:** 68
**Human required:** no (the owner approved the correction on 2026-12-09, after the comparison of models of the same day; no production push in this task)
**Size:** S
## Goal
Since task 68 the service prices every Anthropic call whose prompt exceeds 100 000 tokens at five times the configured prices, whatever the model. That is the price list of Claude Haiku 5.5, the default model, and of no other model the owner may configure: Claude Sonnet 5.5 has one rate for the whole of its context window. With `ASKFOLIO_ANTHROPIC_MODEL=claude-sonnet-5-5`, a request above the threshold would be recorded at five times what Anthropic bills.

After this task the factor is configuration, as the four prices already are, with a default that stays pessimistic. Nothing changes for a deployment that sets nothing.

## The defect
- `packages/shared/src/limits.ts`: `ANTHROPIC_LONG_PROMPT_THRESHOLD_TOKENS = 100_000` and `ANTHROPIC_LONG_PROMPT_PRICE_FACTOR = 5` are constants.
- `packages/service/src/agent/cost.ts`: `providerPricing("anthropic", …)` sets `longPrompt: true` for every Anthropic model, and `recordOf` multiplies the cost by the constant factor when `inputTokens` exceeds the threshold.
- `docs/05-agent-runtime.md` section 9.1, `docs/10-configuration-reference.md` section 2.2 and D34 describe the tier as "Anthropic's", not as Haiku 5.5's.

What it does to a deployment on another model, with the default weight or any other:
- the ledger, the question log and the logs record five times the real cost of such a call, which the documents call its real cost;
- the daily budget and the visitor's ceiling count it five times (times the weight), so they trip early;
- the spend net of a turn (`ASKFOLIO_MAX_TURN_COST_USD`, which compares real cost) is reached five times too early, and the turn is told to answer at once: the visitor gets a shorter investigation than the owner paid for.

It errs on the dear side, so nothing is under-counted (rule 12 holds). It is still a wrong record and a wrong cut.

## What was measured (2026-12-09, the supervisor)
The comparison of models asked by the owner ran the built-in set, the owner's targeted cases and eight questions on the local stack, with a pass-through relay that recorded the usage Anthropic returns for each call (a scratch harness, gone).
- **Haiku 5.5.** The service's cost of a job-offer analysis matches Anthropic's list prices to the token when every prompt stays under the threshold (seven calls, largest prompt 58 000 tokens, 0.0215 USD). The same analysis recorded 0.14 to 0.21 USD in three runs with more tool calls: consistent with prompts above the threshold at five times the prices. The tier is real for this model.
- **Sonnet 5.5** (prices 2.00, 0.10, 2.50 and 10.00 USD per million tokens, set in the local environment). 293 calls over six runs; the largest prompt was 88 957 tokens, so no call met the tier and every recorded cost was the real one. The defect was not met in these runs. It is met by the first job-offer analysis or demanding question whose prompt passes 100 000 tokens, which Haiku's runs reached on this very snapshot.
- **The price lists.** Anthropic's model reference gives Haiku 5.5 "0.10 / 0.50 USD per MTok for prompts up to 100K tokens (0.50 / 2.50 beyond)", and gives Sonnet 5.5 one rate (2 / 10, cache reads 0.10, 5-minute cache writes 2.50) with no tier. Read on 2026-12-09 in the reference bundled with the supervisor's tools; the implementer checks the live pricing page when it can and writes what it found, and a page it cannot reach is not a blocker.

## The decision (the supervisor, within the owner's approval of 2026-12-09)
1. **One new variable, `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR`**, a decimal of at least 1, default 5: what an Anthropic call whose prompt exceeds the threshold costs, as a multiple of the configured prices. `1` says the model has no such tier. The threshold stays the constant of today.
2. **The default is 5 for every model**, the default model or another one. A model whose price list is not known is over-counted, never under-counted (rule 12), as its four prices already fall back to the pessimistic ones. The operator of another model states its price list: the four prices and the factor.
3. **A warning at startup**, with the existing code `default_llm_prices`: `anthropic` is listed, the model is not the default one and the factor is unset. It names the variable, as the warning on the four prices does; one warning may carry both.
4. **The call whose provider is unknown** (docs/05 section 9.1) keeps its rule, with the configured factor in place of the constant when Anthropic is listed.
5. Rejected: no tier at all for a model other than the default one (it would under-count a model that has one, on the operator's silence); a table of models and their price lists in the code (rule 14: the model is configuration, and a price list in the code goes stale).

## Governing documents
`AGENTS.md` (rules 11, 12, 14, 16; "How to make a change"); `docs/05-agent-runtime.md` section 9.1; `docs/10-configuration-reference.md` sections 2.2 and 5; `docs/12-operator-guide.md` section 12; `docs/decisions/D34-anthropic-provider-and-ordered-failover.md`; `working_docs/backlog/68-anthropic-provider-and-failover.md` (decision 9 and its execution notes).

## Scope
### In
- **A decision record, D36**, first: the long-prompt price is part of the model's price list and is configuration; it amends D34 on that one point (D34 gets only its status line; index row).
- **Shared.** The variable in `LIMIT_SPECS` and `serviceEnvSchema` (rule 11), `ServiceConfig`, the warning of decision 3. `ANTHROPIC_LONG_PROMPT_PRICE_FACTOR` stops being a constant other code reads; the threshold stays one.
- **Service.** `cost.ts` reads the factor from the configuration; a factor of 1 multiplies nothing. The pricing of a call whose provider is unknown follows decision 4.
- **Documents.** `docs/05` section 9.1 (the formula and its paragraph), `docs/10` section 2.2 (one row; the row of the input price no longer states the tier as a fact of every model) and section 5 where it speaks of the tier, `docs/12` section 12 (the Anthropic item: with another model, its four prices and the factor), `deploy/.env.example` and `deploy/fly.toml.example` where they list the Anthropic variables, `CHANGELOG.md` under `## 0.3.0` (0.3.0 is not released: no version change).
- **Tests.** Configuration: the default, the range, the warning and its absence (default model; factor set; `anthropic` not listed). Cost: above the threshold at factor 1 the cost is the list price, at the default it is five times it, as today; under the threshold the factor changes nothing; the unknown-provider pricing. No request changes: the tests of the requests of task 68 stay as they are.

### Out (explicitly deferred to which task)
- A configurable threshold: no model the owner considers needs one; a model with a tier at another threshold is over-counted between the two, on the dear side. A later task if one is met.
- The owner's deployment (`fly.toml`: Sonnet 5.5, effort `high`, its prices, the factor `1`, the order, the weight) and the production push: with the owner, after the merge.
- Anything about the answers' length, the prompts or the job-offer phases: not this task.

## Deliverables
D36 and the documents above; the variable and its warning; the cost rule; the tests.

## Acceptance criteria
1. With nothing set, every recorded cost and every counted amount is what it is on `dev` today: the tests of task 68 on the tier pass unchanged in what they assert.
2. With `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR=1`, a call of 150 000 prompt tokens is recorded at the configured prices, once.
3. A value below 1, or not a number, is refused at startup by the configuration schema.
4. The warning of decision 3 is raised in its case and only there.
5. No document says the tier is a fact of every Anthropic model; `docs/10` documents the variable; D36 is in the index.
6. `pnpm lint && pnpm typecheck && pnpm test && pnpm build` pass.

## Verification
- `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'`: exit 0.
- No paid call: the rule is arithmetic on recorded usage and is shown by the tests.

## Notes for the implementer
- Keep it the size of the defect: one variable, one multiplication, their documents and tests. No refactoring of `cost.ts` beyond what the variable needs.
- The owner's ruling of 2026-12-01 applies: a case no deployment meets goes into the notes, not into a mechanism.
- Publish nothing, push nothing, deploy nothing; no paid run; do not read `.env` or `.env.backlog`.

## Execution notes
- 2026-12-09. Task written by the supervisor after the comparison of models (DeepSeek V4.1 Flash, Haiku 5.5 and Sonnet 5.5 at two efforts each) the owner asked for; the owner approved the correction the same day and chose Sonnet 5.5 at effort `high` as the first provider of their deployment, with the OpenAI-compatible provider as the fallback. The owner also decided that the prompts keep their length rule as it is (a trial of a length reminder was not kept).
- 2026-12-09. Implemented (the implementation sub-agent). D36 written first (`docs/decisions/D36-anthropic-long-prompt-price-is-configuration.md`), its index row, and D34's status line "amended by D36". `ASKFOLIO_ANTHROPIC_LONG_PROMPT_PRICE_FACTOR` added to `LIMIT_SPECS` as `decimal(5, 1)`, so it reaches `serviceEnvSchema` and `ServiceConfig` (`anthropicLongPromptPriceFactor`) through the existing limit rules; the constant `ANTHROPIC_LONG_PROMPT_PRICE_FACTOR` is gone, `ANTHROPIC_LONG_PROMPT_THRESHOLD_TOKENS` stays. `cost.ts`: `ProviderPricing.longPrompt` (boolean) became `longPromptFactor` (number): 1 for the OpenAI-compatible provider, the configured factor for Anthropic, and for the unknown provider the largest factor of the listed providers, which is the configured one when Anthropic is listed and 1 otherwise (decision 4); `recordOf` multiplies by it above the threshold, so a factor of 1 multiplies nothing. The three `Pick<ServiceConfig, …>` that feed `callPricingOf` (loop, rewrite, job-offer phases) gained the key. Documents: `docs/05` §9.1 (formula, the paragraph on the tier, the unknown-provider sentence), `docs/10` §2.2 (new row; the input-price row now points at the factor), §5 (P_A as the factor times the window and the output cap), §6 (one sentence after the example) and §7 (the warning and the range), `docs/12` §12, `deploy/.env.example`, `deploy/fly.toml.example`, `CHANGELOG.md` under 0.3.0 (no version change).
  - Choices where the task left one. (a) The warning of decision 3 is merged into the existing Anthropic `default_llm_prices` warning: one warning lists the unset prices and the factor, with a message naming the variable; it is raised when `anthropic` is listed, the model is not the default and at least one price or the factor is unset. The existing test of task 68 on that warning therefore now expects the factor in its `variables` (its four-price subject is otherwise unchanged). (b) The unknown provider's test of task 68 asserted `longPrompt: true`; it now asserts `longPromptFactor: 5`, the same fact under the renamed field. The two tier tests of task 68 (list price up to the threshold, five times above) are unchanged. (c) `deploy/.env.example` gets comment lines only, no assignable line, since the local stack runs the default model and an uncommented `=1` with Haiku would under-count; `deploy/fly.toml.example` gets a commented Sonnet 5.5 block (model, four prices, factor `1`) in the style of its other commented Anthropic lines. (d) The cost tests live in `packages/service/test/agent/anthropic.test.ts`, next to the tier tests of task 68; `packages/service/test/state/cost.test.ts` covers the price helpers, which did not change, and was left as it was.
  - The live pricing page (`https://platform.claude.com/docs/en/about-claude/pricing.md`, fetched on 2026-12-09) confirms the supervisor's reading: Claude Haiku 5.5 is listed twice, up to and over 100,000 tokens (0.10 / 0.50 then 0.50 / 2.50 USD per MTok, cache reads and writes counted in the prompt length), and its "Long context pricing" section says "Claude 4.6 and later models (except Claude Haiku 5.5) … include the full 1M token context window at standard pricing". Claude Sonnet 5.5 has one rate: 2 USD input, 2.50 USD 5-minute cache write, 0.10 USD cache read, 10 USD output per MTok. So Sonnet 5.5 takes factor `1`.
  - Verification: `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'`, exit 0. Tests: shared 418 passed (18 files), state 328 (10), widget 458 (33), cli 916 (38), service 997 (71). No provider was called; nothing committed, pushed or deployed.
- 2026-12-09, the supervised loop and its end (supervisor: Claude Fable 5.2; implementation sub-agent: Claude Opus 5.5, effort medium, the first rung of the owner's ladder; independent reviewer: GPT 6.2 sol, effort xhigh).
  - *The reviewer's pass*: four findings, none on the pricing or the warning, which it found right by reading (its sandbox could not run the container). All four were small and corrected by the supervisor without a second implementation pass: `docs/10` section 5 scopes its worst Anthropic call to the model whose prices it uses and gives Sonnet 5.5's (2.58 USD); `docs/05` section 9.1 no longer says the estimate of an interrupted call bounds a rate, since the long-prompt factor never applies to an estimate without a prompt; the test "changes nothing at or under the threshold" now has a call under it (80 000 tokens) and a fixture whose cache tokens fit its prompt; the unknown-provider test also runs with the OpenAI-compatible provider listed first.
  - *Rung 1*: 1 pass of 2, 0 failure of 2; no finding went back to the implementer.
  - *The supervisor's own review* of the whole change: nothing to correct.
  - *Verification after the corrections*: `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'`: exit 0; shared 418, state 328, widget 458, CLI 916, service 997 tests passed.
  - *Left, with the owner*: their `fly.toml` (Sonnet 5.5 at effort `high`, its four prices, the factor `1`, the OpenAI-compatible provider as the fallback, the weight `0.15`), the Anthropic key in the deployment's secrets, and the production push.
