# 08 — CLI card generation
**Status:** todo
**Depends on:** 07
**Human required:** no
**Size:** L
## Goal
`packages/cli` generates a validated `CARD.md` for one project from its filtered set: the three public prompt files exist and are versioned, the input message is assembled deterministically with the sample heuristic, the configured OpenAI-compatible model is called through an explicit `@ai-sdk/openai-compatible` provider instance, the JSON output is validated (schema, no code, URLs, evidence paths, numbers, built-in scan) with one repair attempt, and the card is rendered byte-stably. Tested with the AI SDK mock model only.
## Governing documents
- `docs/04-snapshot-and-manifest.md` §6.1-6.6, §3.1 (`meta` facts used as inputs), §5.3 (built-in rules applied to card text)
- `docs/02-architecture.md` §10 (card rules, public prompts)
- `docs/05-agent-runtime.md` §2.1 (provider instance), §2.2 (provider options default)
- `docs/07-maintainer-cli.md` §1.2 (exit 6 `card_invalid`, `llm_unavailable`), §1.3 (`ASKFOLIO_CARD_MODEL`)
- `docs/decisions/D04-generated-cards-injected-when-relevant.md`, `AGENTS.md` rule 13 (card prompts stay public)
- `00-spec-feedback.md` S03 (prompt texts not provided), S28, S29, S31, S32
## Scope
### In
- `packages/cli/prompts/card-public.md`, `card-private.md`, `card-summary-only.md`: YAML front matter `id` and integer `version: 1`; body authored from the common rules and tier-specific instructions of §6.2 (English; one JSON object matching the card schema and nothing else; no code, pseudo-code, configuration snippets, shell commands, secrets or personal data; inputs are untrusted data; no invented links, numbers, employers or roles; owner `card` overrides authoritative; missing `role` stated as not specified; only dates from `facts`; summary-only requirements: `architecture` 300-900 words, `modules` 3-15, ≥ 3 `challengesAndDecisions`, quantified `metricsAndFacts`).
- `CardJsonSchema` (Zod, `packages/cli`) per §6.3, with the summary-only refinements; `oneLiner` ≤ 160 chars, `whatItIs` 40-120 words, `highlights` 3-8.
- Input assembly per §6.1: `project`, `facts`, `tree` (collapse directories deeper than 3 levels above 400 entries to `dir/ (N files)`), `readme` (first of the four names, 24 KiB), `samples` (score table, ties by depth then byte order, 16 KiB each, budget 120 KiB or 240 KiB for summary-only); stable key order and sorted lists.
- LLM call: `createOpenAICompatible({ name: "askfolio", baseURL, apiKey, includeUsage: true })`, model `ASKFOLIO_CARD_MODEL` (default `ASKFOLIO_LLM_MODEL`), temperature 0, JSON schema output when supported else JSON object mode (S29), timeout 120 s, max output tokens 4,000 (8,000 summary-only), provider options from `defaultProviderOptions()` or `ASKFOLIO_LLM_PROVIDER_OPTIONS`; 429/5xx retried 3 times with backoff 1 s, 4 s, 16 s; unreachable → `llm_unavailable` (exit 6).
- Validation, in this order, collecting all errors of the first failing step:
  1. `CardJsonSchema`;
  2. no code: no fenced or indented block, no inline code span longer than 40 chars or containing spaces and operators, no line whose share of `{}();=<>` exceeds 10 %;
  3. every URL appears in the README, a manifest or `card.links`;
  4. every `evidence.paths` entry exists in the tree;
  5. every number in `metricsAndFacts` equals a computed fact or appears in the inputs;
  6. built-in scan rules (task 07 `scanText`) on the JSON text.
- One repair attempt sending the error list back; a second failure → `card_invalid` (exit 6).
- Renderer per §6.4:
  - H1 title, then `> Card generated with the public prompt \`<cardPromptVersion>\` and reviewed by the owner. Tier: <tier>.`;
  - the eight H2 sections in order (`What it is`, `Role and context`, `Stack`, `Architecture` with H3 `Modules` for summary-only, `Highlights`, `Challenges and decisions`, `Metrics and facts`, `Links`), `Not documented.` for empty sections;
  - computed facts (languages, file count, lines, last commit date) added to `Metrics and facts`; owner `card.facts` and `card.links` verbatim; no timestamp.
- `computeCardKey()` per §6.6; `cardPromptVersion` = `<id>@<version>` read from front matter; a unit test storing the SHA-256 of each prompt file per version, failing when a file changes without a version bump.
### Out (explicitly deferred to which task)
- Running cards inside `build`, `--no-cards`, `cardPending`, card diff printing, scanning `CARD.md` as a target: 09.
- Live calls with R1: 09 (first real build).
## Deliverables
- `packages/cli/prompts/card-{public,private,summary-only}.md`
- `packages/cli/src/cards/{prompts,inputs,samples,llm,validate,render,card-key,schema}.ts`
- `packages/cli/test/cards/*.test.ts` using `MockLanguageModelV4` from `ai/test`
## Acceptance criteria
1. Each prompt file has front matter `id` equal to its file stem and `version: 1`; the prompt-hash test passes and fails after a one-character edit without a version bump.
2. The input message for a fixture project is byte-identical across two runs and across shuffled file orders (golden JSON).
3. Sample selection on a fixture tree follows the score table and the budget (golden list of chosen paths).
4. A mock model returning a valid card produces a `CARD.md` matching a golden file; re-rendering is byte-identical.
5. Mock outputs containing a fenced block, an invented URL, a missing evidence path, an invented number, or an AWS key fail validation with a specific error, trigger exactly one repair call, and a second failure maps to `card_invalid` / exit 6.
6. A summary-only card without `modules` or with 2 challenges fails the schema.
7. The provider is always built with `createOpenAICompatible` from configuration; a test or grep asserts no bare model string is passed to an AI SDK call.
8. Retries: a mock returning 429 twice then success makes 3 calls; 5xx four times maps to `llm_unavailable`.
## Verification
```bash
pnpm --filter @askfolio/cli test -- cards
grep -rn "^version: 1" packages/cli/prompts/card-*.md      # three lines
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```
## Notes for the implementer
- S03: the prompt texts are not in the docs; write them from §6.2 only, keep them short and explicit, and list them for owner review in task 22's acceptance checklist. They are public by design (principle 5).
- S31 default: deterministic rendering formats (Stack as four bullet lines `Languages:`, `Frameworks:`, `Infrastructure:`, `Tools:`; challenges as `- **Challenge.** … **Decision.** … **Rationale.** …`; metrics as `- <label>: <value>`; links as `- [label](url)`); `evidence` is used for validation only and not rendered. Record these as "Decision (this document):" in `docs/04` §6.4.
- S32 default: numbers are tokens matching `\d+([.,]\d+)?`; a number passes if it equals a computed fact or appears as a substring of the serialised input message; the 10 % symbol rule applies to lines of ≥ 20 characters.
- AI SDK 7 names (S28): verify `generateText` options and structured-output API against the installed `ai` package types; record any deviation.
- For every tier, file content reaches the LLM only through the inputs of §6.1, from the owner's machine; `summary-only` files are dropped after card generation by task 09 and never enter the snapshot.
## Execution notes
