# 10 — CLI card generation
**Status:** done
**Depends on:** 09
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
  6. built-in scan rules (task 09 `scanText`) on the JSON text.
- One repair attempt sending the error list back; a second failure → `card_invalid` (exit 6).
- Renderer per §6.4:
  - H1 title, then `> Card generated with the public prompt \`<cardPromptVersion>\` and reviewed by the owner. Tier: <tier>.`;
  - the eight H2 sections in order (`What it is`, `Role and context`, `Stack`, `Architecture` with H3 `Modules` for summary-only, `Highlights`, `Challenges and decisions`, `Metrics and facts`, `Links`), `Not documented.` for empty sections;
  - computed facts (languages, file count, lines, last commit date) added to `Metrics and facts`; owner `card.facts` and `card.links` verbatim; no timestamp.
- `computeCardKey()` per §6.6; `cardPromptVersion` = `<id>@<version>` read from front matter; a unit test storing the SHA-256 of each prompt file per version, failing when a file changes without a version bump.
### Out (explicitly deferred to which task)
- Running cards inside `build`, `--no-cards`, `cardPending`, card diff printing, scanning `CARD.md` as a target: 11.
- Live calls with R1: 11 (first real build).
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
pnpm --filter @askfolio/cli test cards
grep -rn "^version: 1" packages/cli/prompts/card-*.md      # three lines
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```
## Notes for the implementer
- S03: the prompt texts are not in the docs; write them from §6.2 only, keep them short and explicit, and list them for owner review in task 27's acceptance checklist. They are public by design (principle 5).
- S31 default: deterministic rendering formats (Stack as four bullet lines `Languages:`, `Frameworks:`, `Infrastructure:`, `Tools:`; challenges as `- **Challenge.** … **Decision.** … **Rationale.** …`; metrics as `- <label>: <value>`; links as `- [label](url)`); `evidence` is used for validation only and not rendered. Record these as "Decision (this document):" in `docs/04` §6.4.
- S32 default: numbers are tokens matching `\d+([.,]\d+)?`; a number passes if it equals a computed fact or appears as a substring of the serialised input message; the 10 % symbol rule applies to lines of ≥ 20 characters.
- AI SDK 7 names (S28): verify `generateText` options and structured-output API against the installed `ai` package types; record any deviation.
- For every tier, file content reaches the LLM only through the inputs of §6.1, from the owner's machine; `summary-only` files are dropped after card generation by task 11 and never enter the snapshot.
## Execution notes

### What was done
- `packages/cli/prompts/card-{public,private,summary-only}.md`: front matter `id` (file stem) and `version: 1`; bodies authored from §6.2 only (S03): the input description, the eight common rules, the field list of the schema, and the tier instructions. Listed for owner review in task 27.
- `packages/cli/src/cards/`: `schema.ts` (`CardJsonSchema`, `SummaryOnlyCardJsonSchema`, strict objects, `LinkSchema` of `@askfolio/shared`, `cardResponseJsonSchema` through `z.toJSONSchema`), `prompts.ts` (front matter parser, `cardPromptVersion`), `samples.ts` (score table, ranking, 16 KiB truncation, budgets), `inputs.ts` (the §6.1 message, tree collapse, README), `llm.ts` (`createCardModel`: one `createOpenAICompatible({ name: "askfolio", baseURL, apiKey, includeUsage: true, supportsStructuredOutputs: true })`, `provider.chatModel(cardModel)`; `CardLlm`: `generateText` with temperature 0, `maxOutputTokens` 4,000/8,000, `timeout` 120 s, `maxRetries: 0`, provider options passthrough, 1/4/16 s backoff on 429 and 5xx, JSON object fallback), `validate.ts` (the six steps), `render.ts`, `card-key.ts` (`computeCardKey`), `index.ts` (`generateCard`: prompt, inputs, call, validation, one repair, render; nothing is written).
- Reuse: `scanText`, `applyAllowlist` and `CARD_PATH` of task 09; `byteOrder`, `languageOf`, `isManifest` of task 08; `LinkSchema`, `codePointLength`, `toWellFormed`, `CARD_PROMPT_VERSIONS`, `parseCliConfig` (`cardModel`, `llmProviderOptions`) of `@askfolio/shared`. New exact dependencies of `@askfolio/cli`: `ai` 7.0.148, `@ai-sdk/openai-compatible` 3.0.75, `zod` 4.6.7 (the version of the lockfile).
- Tests `test/cards/` (7 files, 149 tests), all with `MockLanguageModelV4` from `ai/test` or a stubbed `fetch` (no network): prompt front matter, S41 mirror, prompt and JSON Schema hashes per version and the one-character-edit failure (criterion 1); golden input message, byte-identical across runs and three file orders (2); score table and golden sample lists for both budgets (3); golden `CARD.md` for public and summary-only, byte-identical re-render (4); a fenced block, an invented URL, a missing evidence path, an invented number, an AWS key and invalid JSON each fail their step with one specific error, make exactly one repair call, and a second failure is `card_invalid` exit 6, the key never in the message (5); summary-only without modules, with 2 challenges, with a short architecture and unquantified metrics fail the schema (6); the request through the real provider instance (URL, bearer, model id, temperature, `max_tokens`, `response_format` `json_schema` non-strict, provider options, messages) and a source scan for bare model strings (7); 429 twice then success makes 3 calls with waits of 1 s and 4 s, 5xx four times is `llm_unavailable` after 1, 4 and 16 s (8). Also the JSON object fallback, 401 and unreachable endpoint, every validation detail, `cardKey` inputs, the renderer's layout rules, and a linear-time test of every card pattern on 21 adversarial 512 KiB lines (bound 5 s; the whole file runs in about 1 s).

### Decisions and feedback items
- S03 default applied (prompts authored from §6.2, version 1, owner review in task 27). S28 default applied: `instructions`, `messages`, `output`, `temperature`, `maxOutputTokens`, `timeout`, `maxRetries`, `providerOptions` exist in `ai` 7.0.148; structured output is `Output.object` / `Output.json`; the SDK's retries are off and the documented backoff is application code. S29 default applied (schema mode first, JSON object mode once after a 4xx naming `response_format`; provider options from `@askfolio/shared` `defaultProviderOptions`). S31 default applied and recorded in docs/04 §6.4. S32 default applied. S41 default applied (test asserts the shared constants equal the front matter). S51, S59 (`card-<tier>@<version>`), S66 and S67 respected.
- Added S68 with its defaults applied and recorded in docs/04 §6.1, §6.3 and §6.4: message format and order, tree collapse at depth 4, score precedence (tests first), skip-and-continue budget, "quantified" = a digit in one value, non-strict JSON Schema, fixed timeout and retries (the agent's `ASKFOLIO_LLM_TIMEOUT_MS`/`MAX_RETRIES` do not apply), checks on decoded strings, operator set, URL matching, evidence directories, computed-fact equality, card allow entries applied during validation, repair message text in `cards/index.ts`.
- `@ai-sdk/openai-compatible` ignores a per-model configuration (`languageModel(id, config)` drops `config`), so one provider instance with `supportsStructuredOutputs: true` serves both modes: JSON object mode is a call without a schema (`Output.json`).

### Deviations
- The Verification command `test -- cards` does not reach vitest's filter (it ran the whole CLI suite, 382 tests); it is now `test cards`, as in tasks 08 and 09.
- The JSON Schema of each tier is hash-recorded per prompt version next to the prompt files (§6.2 requires a bump when the card schema changes).

### Verification
- Container: `pnpm --filter @askfolio/cli test cards` 7 files, 149 tests passed; `grep -rn "^version: 1" packages/cli/prompts/card-*.md` three lines. Baseline lint (biome, dependency check), typecheck, test (shared 270, state 259, cli 382, service 1, widget 1) and build: all pass. The built `dist/cards/` loads the three prompts from `prompts/`.
- Windows host (S02, after `pnpm install --frozen-lockfile && pnpm build`): the whole CLI suite, 19 files and 382 tests, passes natively.
- No live LLM call (none in this task's Verification; the first one is task 11).

### Follow-ups
- Task 11: per project needing a card, `createCardModel(config)` once per build, `generateCard({ config, project, facts: { stats, stack, committedAt }, paths: report.kept, filesDir, model, providerOptions: config.llmProviderOptions, output })`, write `markdown` atomically as `CARD.md`, scan it with `scanTarget` (`kind: "card"`), record `computeCardKey(...)`, `cardPromptVersion` and `cardModel`; `card.oneLiner` and `card.stack.frameworks` feed `index.md` (S31).
- Task 26: changing a prompt, the card schema, the sample heuristic or the repair message bumps the affected prompt versions and runs `askfolio eval` (AGENTS.md step 6).

### Review
The independent review approved with fixes (two major, four minor, two nits); a live card generation through R1 succeeded with the request shape unchanged. Every finding was accepted and fixed in one extra commit.
1. Major: the renderer escaped only `#`. Every line of model and owner text is now trimmed, and a line that would start a heading, a setext underline, a block quote, a code fence, a thematic break or raw HTML gets a backslash, so no field adds block structure (lists stay); one test per case, docs/04 §6.4 and S68 updated. This also covers finding 7.
2. Major (rule 11, S27): the fixed card values (timeout, token limits, backoff, sample size and budgets, tree collapse, README size, listed errors) are named `CARD_*` constants of `@askfolio/shared` `limits.ts`, imported by the CLI and its tests; no variable added. docs/10 §1 says on `ASKFOLIO_LLM_TIMEOUT_MS` and `ASKFOLIO_LLM_MAX_RETRIES` that the card call uses the fixed values of docs/04 §6.3.
3. Minor: a bullet indents only non-empty continuation lines (test: no trailing space in the card).
4. Minor: the three prompts tell the model that the CLI appends `facts.stats`, the languages, the commit date and `project.card.facts`, so it does not repeat them; the summary-only quantified rule now points to other numbers of the inputs. Hashes re-recorded, version 1 kept (unreleased).
5. Minor: the schema hash covers the JSON Schema and every refinement constant of §6.2-6.3 (word counts, counts, the quantified pattern), with a note that a zod upgrade may need re-recording.
6. Nit: `selectSamples` reads the size first and skips, unread, a file that cannot fit even truncated; skip-and-continue unchanged (test).
8. Nit: number tokens are `\d+([.,]\d+)*`; `1,234,567` reads as 1234567 (tests); regexes stay linear (9 more adversarial units).

After the fixes: container baseline lint, typecheck, test (shared 270, state 259, cli 407, service 1, widget 1) and build pass; `test cards` 174 tests; Windows host CLI suite 407/407.
