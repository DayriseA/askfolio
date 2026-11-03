# 33 — API card writer: generous inputs, adaptive tree bound, agentic evaluation
**Status:** done
**Depends on:** 30
**Human required:** no (uses R1, R5 for two targeted card calls)
**Size:** M
## Goal
The default card writer stops saving tokens at build time. Its message gets the named budgets of `docs/04` §6.1 (README 32 KiB, samples 32 KiB each within 192 KiB, 176 KiB for `summary-only`), a tree bounded by `CARD_TREE_MAX_BYTES` with the adaptive collapse levels 4, 3, 2, 1, and the output and timeout limits of §6.3. `CARD_API_INPUTS_VERSION` is bumped, so API-written cards are rebuilt and local ones are not. A targeted paid run shows the effect on one large project and one `summary-only` project. A written evaluation of an agentic API writer ends with a recommendation for the owner, without implementing it.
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
### What was done
- `@askfolio/shared` `limits.ts`: `CARD_TREE_MAX_BYTES` (48 KiB), `CARD_TREE_COLLAPSE_LEVELS` (4, 3, 2, 1), `CARD_README_MAX_BYTES` 32 KiB, `CARD_SAMPLE_MAX_BYTES` 32 KiB, `CARD_SAMPLE_BUDGET_BYTES` 192 KiB, `CARD_SUMMARY_ONLY_SAMPLE_BUDGET_BYTES` 176 KiB, `CARD_MAX_OUTPUT_TOKENS` 8,000, `CARD_SUMMARY_ONLY_MAX_OUTPUT_TOKENS` 16,000, `CARD_LLM_TIMEOUT_MS` 300 s; `CARD_TREE_COLLAPSE_THRESHOLD` and `CARD_TREE_COLLAPSE_DEPTH` removed. No variable (S96 (d)).
- `packages/cli/src/cards/inputs.ts`: the tree bound of §6.1. `treeBytes` (the bytes of `tree` as the message writes it, from `[` to `]`: each entry's JSON string plus its line break, indent and comma; review fix); the whole tree when it fits, else the first level of `CARD_TREE_COLLAPSE_LEVELS` that fits (a directory L levels deep is `dir/ (N files)`, N every file below it), else the level-1 entries in byte order while they fit beside a last entry `(N more entries)`. `collapseTree` also returns `level` and `omitted`; the S92 map holds only the collapsed entries sent, so the last entry and any entry the cut left out are never valid evidence. `CardInputs` carries `treeLevel` and `treeOmitted`. `CARD_API_INPUTS_VERSION` 2, with the history of both versions in its comment.
- `cards/index.ts`: a debug line per card with the message size, the tree (entries and level), the README size and the sample count; `cards/llm.ts`: a debug line with the input and output tokens the provider reported. The header comments of `llm.ts` and `samples.ts` name the constants (`samples.ts` now says a heuristic change bumps `CARD_API_INPUTS_VERSION`, not the prompts).
- A length refusal: no code change, the existing path already fails with `llm_unavailable` and `HTTP <status>: <provider message>`; now tested.
- `docs/04` §6.1: one "Decision (this document)" sentence: the `(N more entries)` entry is last, `(1 more entry)` for one, never a valid evidence path. `00-spec-feedback.md` S96: "Applied in task 33", a finding on the JSON overhead, and the evaluation of (e).
- Tests (`packages/cli/test/cards/`, CLI 649 to 678): `inputs.test.ts` the constants, `treeBytes`, every path kept for 2,001 paths at any depth (the 400-path rule gone), the exact boundary (a tree of exactly 48 KiB is whole, one byte more collapses), level 4 with counts at any depth and `(1 file)`, five golden trees (level, entries, bytes, SHA-256 of the entries) for a flat root of 3,000 files (the shape the old rule sent whole: now 1,889 files and `(1111 more entries)`), a deep project (level 3), a mixed one (level 2), 30 root directories of 100 files (level 1) and a root of 3,000 files with two directories (cut: `apps/` kept, `zeta/` left out), `(1 more entry)`, a single path larger than the bound, the bounded tree and its level in `assembleCardInputs`, the `docs/04` §6.1 limits table and the §6.3 call limits against the constants, the documented worst case, and the largest synthetic message as sent; `samples.test.ts` sizes relative to `CARD_SAMPLE_MAX_BYTES`, golden lists for both budgets (`summary-only` now the smaller), files that cannot fit never read; `validate.test.ts` the S92 rules on a byte-forced level-4 tree, an entry of a level-2 tree accepted and kept as its directory, a level-4 annotation refused in a level-2 tree, a kept level-1 entry of a cut tree accepted, its `(N more entries)` refused, an entry the cut left out refused while its directory and files pass; `generate.test.ts` the S92 generation tests on a byte-forced tree, `maxOutputTokens` from the constant; `llm.test.ts` `max_tokens` from the constants, a 400 for the context length fails with `llm_unavailable`, exit 6, the provider's message and no retry; `render-and-key.test.ts` `api:<model>:2`, and keys of the same inputs recorded before the bump: the local card's key unchanged, the API card's key at version 1 differs from the current one.

### Decisions and feedback items
- S96 (a) to (d) defaults applied; S92 rules unchanged and applied at every level; S68 unchanged except the tree rule; S95 (k): no eval here.
- No card prompt changed: the `@2` prompts already describe `dir/ (N files)` and `(N more entries)` (task 30), so every prompt keeps its version and only API-written cards are rebuilt.
- Decision (`docs/04` §6.1): the place and the singular of the last entry, above.

### Deviations
- The status went to `in-progress` only with the final commit (the branch already existed).
- The scratch workspace pinned the locked commits with `ref: <full hash>` in its copy of `askfolio.yaml` instead of copying `lock.json`, so `hg-poc` stayed at `a0a3900a7c` (its scan fails at current `main`) and `checkout-surge` at `ebed3788da`.
- Finding, fixed after the review: the first version counted one byte per entry while the message spends about nine; the bound now counts the serialised tree (Review, below).

### Measured without a paid call (input assembly on `card prepare` output)
Scratch workspace with the three projects at their locked pins, `card prepare --all` (no model call), then `assembleCardInputs` of version 1 (the code of `dev`) and of version 2 over each prepared `files/`:

| Project | Tier | Files | Tree v1 | Tree v2 | README | Samples v1 | Samples v2 | Message v1 | Message v2 |
|---|---|---|---|---|---|---|---|---|---|
| `checkout-surge` | public | 773 | 422 entries, level 4 | 773 entries, whole (40,095 B as sent) | 17,274 B | 42, 122,834 B, 4 cut | 42, 196,604 B, 2 cut | 172,466 B | 267,996 B |
| `hg-poc` | summary-only | 783 | 451 entries, level 4 | 783 entries, whole (41,417 B) | 4,287 B | 92, 245,750 B | 72, 180,223 B | 296,804 B | 248,373 B |
| `repos-backup` | private | 27 | 27 entries, whole | 27 entries, whole (852 B) | 4,759 B | 20, 101,077 B | 20, 101,077 B | 114,958 B | 114,958 B |

No owner project needs a collapse any more. `hg-poc` loses 20 samples (budget 240 to 176 KiB) and gains its whole tree.

### The targeted paid run (R1, `deepseek/deepseek-v4.1-flash-1017` through OpenRouter)
- Scratch workspace `%TEMP%\askfolio-t33-scratch`: the owner's `askfolio.yaml` reduced to `checkout-surge` and `hg-poc` (their exclusions and every `scan.allow` entry kept; none targets `repos-backup`), refs pinned to the locked commits, and `profile/`. The owner workspace was only read.
- `node packages/cli/dist/bin.js build --workspace "$SCRATCH"`: exit 0, 55 s, `2 cards changed`. `checkout-surge   files ✔ 773 files, 7.4 MiB   card ✔ regenerated (card-public@2)`: message 267,996 bytes, whole tree (773 entries), 42 samples, one call, no repair, 69,104 input and 4,702 output tokens. `hg-poc   files ✔ (dropped, summary-only)   card ✔ regenerated (card-summary-only@2)`: message 248,373 bytes, whole tree (783 entries), 72 samples, one call, no repair, 69,856 input and 9,678 output tokens. About 3.6 to 4 bytes per token, prompt included.
- Provider usage (OpenRouter key endpoint): 3.59266824 USD before, 3.651311184 after: 0.0586 USD for both cards (about 0.21 USD at the pessimistic prices of `docs/10` §1).
- Against the `@1` cards of the owner's snapshot: `checkout-surge` 954 words and 6,086 bytes (was 1,120 and 7,292), every section filled, 7 highlights (8), 5 challenges (6), 13 metrics (13), 1 link (1), architecture 143 words (162), more specific (five processes named). `hg-poc` 1,796 words and 12,621 bytes (1,802 and 12,606), every section filled except Links (`Not documented.`, as before), 15 modules (15), architecture about 645 words (616; within 300 to 900), 8 highlights (7), 6 challenges (6), 13 metrics (15); modules named at the service level (`app.services.post_publishing`, `app.services.publish_jobs`) rather than by directory. Line 3 of both is the API provenance line of `@2`.
- The scratch workspace was deleted. No eval (S95 (k)); nothing deployed; the production image is untouched.

### Evaluation of an agentic API writer (S96 (e), full text there)
- Quality: the one-call writer now sends whole trees and 2.6 to 3.6 % of the owner's large projects as ranked samples; an agent could read what the samples miss, a bounded gain, largest for `summary-only`; no card has been reported wrong for lack of input.
- Cost: 0.029 USD per card measured; an agentic card with 12 steps and a 256 KiB tool budget costs up to about 1.0 USD at the pessimistic prices (about 0.30 with prefix caching), 2 to 6 times the one-call worst case; the caps must be explicit.
- Determinism and caching: a tool loop is less repeatable than one call at temperature 0, so diffs are noisier; the checks are unchanged. Caching pays in a loop, not in one call.
- Boundary and security: the tools are in `service` (about 1,300 lines: scope view, tiers, ripgrep); a tier-free core in `@askfolio/shared/node` or a separate set in `cli`. No write, shell or network tool; the risks are injected content and cost (bounded by the caps), and more private code sent to the provider (`docs/06` §10).
- Recommendation: do not implement now; keep the one-call writer as the default and the local writer for full-read cards; revisit after task 35 if a reviewed API card is found thin for lack of input. Implementing it takes a decision record, a writer id in `cardKey`, changes to `docs/04`, `docs/07` and `docs/06`, the tool core, mock-model tests and one paid run (size L).

### Verification
- Container: `pnpm --filter @askfolio/cli test cards` 9 files, 283 tests pass. Baseline: lint (biome, dependency check), typecheck and build pass; tests shared 297, state 273, widget 219, cli 678 (649 before), service 815. After the review fix: shared 297, cli 679.
- Host: `pnpm install --frozen-lockfile && pnpm build` pass; the build above, exit 0.
- No raw control byte in `docs/04`, `00-spec-feedback.md`, this file or the README. No container or background process left.

### Follow-ups
- Task 35: the owner's real cards. A default build there rebuilds every API card (prompts `@2` since task 30, and now inputs version 2); local cards are not affected by this task.
- Owner decision, optional: the agentic writer (S96 (e)).

### Review
The independent review approved with fixes; the supervisor ruled the JSON-overhead finding a correctness issue to fix here, in one commit:
1. Major: `treeBytes` counts the tree as the message writes it (`[`, then per entry a line break, four spaces and its JSON string, commas between entries, then a line break, two spaces and `]`), equal to the serialised bytes; the cut after level 1 uses the same count. `limits.ts` and `docs/04` §6.1 (the table's Bounds cell, the tree-bound sentence, the worst case re-derived: about 108,600 tokens for `summary-only`, about 109,000 for `public` with typical code, about 113,000 with code dense in quotes, inside the window). The five golden shapes regenerated (the flat root now keeps 1,889 files and `(1111 more entries)`); new tests: the count equals the serialised tree for escapes and non-ASCII names, every golden tree's serialised size equals its count, and for 8,649 root names of 2 bytes (the old count would have sent 86 KiB) the tree extracted from the message is at most `CARD_TREE_MAX_BYTES`. The owner's projects still get their whole tree: 40,095, 41,417 and 852 bytes, from the `input.json` files that task 31 prepared in the owner workspace (read only).
2. Nit: the cut's comment says each kept entry shortens the last entry by at most 2 bytes.
- `CARD_API_INPUTS_VERSION` stays 2: no card written with the first version 2 is locked anywhere (the two cards of the paid run lived in the scratch workspace, deleted), and the owner's projects get the same message under both counts, so no card could differ. No paid call.
