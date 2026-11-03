# 33 — API card writer: generous inputs, adaptive tree bound, agentic evaluation
**Status:** todo
**Depends on:** 30
**Human required:** no (uses R1, R5 for two targeted card calls)
**Size:** M
## Goal
The default card writer stops saving tokens at build time. Its message gets the named budgets of `docs/04` §6.1 (README 32 KiB, samples 32 KiB each within 192 KiB, 256 KiB for `summary-only`), a tree bounded by `CARD_TREE_MAX_BYTES` with the adaptive collapse levels 4, 3, 2, 1, and the output and timeout limits of §6.3. `CARD_API_INPUTS_VERSION` is bumped, so API-written cards are rebuilt and local ones are not. A targeted paid run shows the effect on one large project and one `summary-only` project. A written evaluation of an agentic API writer ends with a recommendation for the owner, without implementing it.
## Governing documents
- `docs/04-snapshot-and-manifest.md` §6.1 (limits table, tree bound, reasoning), §6.2 (versioning rule), §6.3 (output limits, timeout, the evidence rule for collapsed entries), §6.6
- `docs/10-configuration-reference.md` §1 (prices, for the cost estimate)
- `docs/decisions/D21-card-writers-api-or-local-agent.md`, `docs/11-roadmap.md` §3 (agentic API card writer)
- `AGENTS.md` rules 11, 13; "How to make a change" step 6; the dependency direction between `service` and `cli`
- `00-spec-feedback.md` S96 (all), S95 (k), S68, S92
## Scope
### In
- `@askfolio/shared` `limits.ts`: `CARD_TREE_MAX_BYTES`, `CARD_TREE_COLLAPSE_LEVELS`, the new values of `CARD_README_MAX_BYTES`, `CARD_SAMPLE_MAX_BYTES`, `CARD_SAMPLE_BUDGET_BYTES`, `CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES`, `CARD_MAX_OUTPUT_TOKENS`, `CARD_SUMMARY_ONLY_MAX_OUTPUT_TOKENS`, `CARD_LLM_TIMEOUT_MS`; `CARD_TREE_COLLAPSE_THRESHOLD` and `CARD_TREE_COLLAPSE_DEPTH` removed.
- `packages/cli/src/cards/inputs.ts`: the tree bound of §6.1 (whole tree, then levels 4 to 1, then the `(N more entries)` fallback), the collapsed-entry map of S92 kept for the evidence check; `CARD_API_INPUTS_VERSION` bumped. A card prompt changes only if its text must (the tree description already covers a collapsed entry at any depth); then bump its version and say why.
- A provider refusal for the message length fails with `llm_unavailable` and the provider's message (§6.1).
- Tests: golden trees for a flat project of 3,000 root files, a deep project, a mixed one, and one that needs the fallback, each within the bound; the old 400-path rule gone; budgets and per-sample size from the constants; evidence copied from a level-2 entry accepted, from the fallback entry refused; `cardKey` of an API card changes with the version and that of a local card does not.
- Measured without a paid call: the tree level and the message size each owner project gets (from the input assembly), in the execution notes.
- The targeted paid run of the Notes.
- The written evaluation of an agentic API writer (S96 (e)): recorded under S96 as "Evaluation (task 33)" and in the execution notes, ending with a recommendation and what its implementation would take. No code for it.
### Out (explicitly deferred to which task)
- Implementing an agentic writer: only after the owner decides (a new decision, `docs/11` §3).
- The step-6 eval: 35 (S95 (k)).
## Deliverables
- Constants, input assembly, tests, the S96 evaluation, execution notes with the measured sizes, the card calls, their tokens and their cost.
## Acceptance criteria
1. Every new test passes; lint, typecheck, test and build pass.
2. The two targeted cards build with exit 0 (after at most one rerun of a failing one); the execution notes compare them with the `@1` cards of the owner's snapshot (size, sections filled, the architecture of the `summary-only` card).
3. The evaluation states a recommendation and its reasons.
## Verification
```bash
pnpm --filter @askfolio/cli test cards                                                  # container
pnpm lint && pnpm typecheck && pnpm test && pnpm build                                 # container
pnpm install --frozen-lockfile && pnpm build                                           # on the host
set -a; . ./.env; . ./.env.backlog; set +a; unset ASKFOLIO_PUBLIC_URL                  # on the host
node packages/cli/dist/bin.js build --workspace "$SCRATCH"; echo "exit=$?"            # on the host, scratch workspace of the Notes
```
## Notes for the implementer
- Frugality: two card calls through R1, one per project, plus a repair if one happens; rerun only a project that failed, once. Record the provider's usage before and after. No eval (S95 (k)).
- Scratch workspace: a new directory with the owner's `askfolio.yaml` reduced to `checkout-surge` (public, 773 files, the large one) and `hg-poc` (`summary-only`), their `scan.allow` entries and exclusions, and `profile/`; delete it afterwards. The owner's snapshot is left for task 35.
- The evaluation compares, at least: expected card quality on large and `summary-only` projects; cost per card and its bound (steps, tokens); determinism and repeatability; prompt caching; the package boundary (the tools are in `service`, and `service` and `cli` never import each other); a tool loop over owner content at build time (prompt injection, rule 2 concerns the runtime agent only); the tests it would need; what the local writer already covers.
## Execution notes
