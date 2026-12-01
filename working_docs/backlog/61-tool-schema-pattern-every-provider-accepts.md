# 61 — A tool parameter pattern every provider accepts
**Status:** done
**Depends on:** 60
**Human required:** no (the owner agreed to the task on 2026-12-01; one paid check of a fraction of a cent by the supervisor; no production push, see task 43)
**Size:** S
## Goal
The schema of the `search_files` tool carries a `pattern` for its `glob` parameter. One provider's schema validator refuses the way that regular expression is spelled, so every chat turn fails on that provider before the model reads anything. The same set of characters, spelled so that strict regular-expression dialects accept it, passes. `docs/02-architecture.md` section 2 says any OpenAI-compatible endpoint works by configuration only: a pattern's spelling must not stand in the way.

## The evidence
The owner's trial of another model on 2026-12-01 (`meta/muse-ember` through OpenRouter, served by its Google endpoint; local stack, the owner's snapshot). Every chat turn ended with `service_unavailable`. The provider's answer, read through a logging relay:

```
HTTP 400 Invalid JSON schema: "^[A-Za-z0-9_.*?{},/!\\-[\\]]+$" is not a "regex"
```

The same request with the pattern `^[A-Za-z0-9_.*?{},/!\[\]-]+$` returned HTTP 200 and a tool call. The supervisor's reading, not the provider's statement: the `[` left unescaped inside the character class is what a strict dialect refuses, as ECMAScript's `v` flag does (it reads it as the start of a nested class).

## Governing documents
- `docs/02-architecture.md` section 2 (provider by configuration); `docs/05-agent-runtime.md` sections 2.1 and 3.3 (the `glob` parameter's characters)
- `AGENTS.md` rules 10 (the byte-stable prompt prefix) and 14 (the provider instance)
## Scope
### In
- `SEARCH_GLOB_PATTERN` in `packages/shared/src/tools.ts`: the same accepted strings, a spelling strict dialects accept.
- A test that the new pattern accepts exactly what the old one did, and a test on the JSON schema the model receives: every `pattern` of every agent tool's input schema compiles as an ECMAScript regular expression with the `u` flag and with the `v` flag.
- The documents, where they quote the spelling or need to say why it is spelled so.
### Out (explicitly deferred to which task)
- Sending a call that forbids tools without the tool definitions, for providers without `tool_choice: "none"`; a model change; the routing options: all three belong to the model question noted in task 43.
- The production push: carried by task 43.
## Deliverables
- The change, its tests, the documents; execution notes.
## Acceptance criteria
1. The pattern sent for `glob` compiles with the `u` flag and with the `v` flag, and so does every other `pattern` of the agent tools' input schemas; a test pins it and fails on the old spelling.
2. The new pattern accepts and refuses exactly the strings the old one did; a test compares the two over every single character and over the existing cases.
3. What `search_files` accepts and refuses is unchanged, and so are its other checks (`..`, a leading `/`, the brackets ripgrep refuses, the length).
4. The provider that refused the schema accepts it: one chat turn on the local stack with that model ends with an answer (the supervisor's check).
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
## Notes for the implementer
- The spelling the provider accepted is `^[A-Za-z0-9_.*?{},/!\[\]-]+$`: both brackets escaped, the hyphen last.
- The tool schema is part of the request's prefix (rule 10): it changes once, with this task, and is stable from then on. Say in the execution notes whether any pinned hash or version of the tool definitions had to follow.
- No real provider in tests.
## Execution notes
- 2026-12-01. `SEARCH_GLOB_PATTERN` (`packages/shared/src/tools.ts`) is now `/^[A-Za-z0-9_.*?\{\},\/!\-\[\]]+$/`: every class syntax character escaped, the same accepted strings. The spelling the provider accepted (`^[A-Za-z0-9_.*?{},/!\[\]-]+$`) still fails ECMAScript's `v` flag (unescaped `{`, `}`, `/` and a bare `-` in the class), so criterion 1 needed the fuller escaping; strict and lenient dialects (RE2, PCRE, Python, ECMAScript with or without `u`) all accept an escaped punctuation character. Biome's `noUselessEscapeInRegex` fix reverts the escapes, so the literal carries a `biome-ignore` with the reason.
- Tests: `packages/shared/test/tools.test.ts` compares the new and old spellings over every UTF-16 code unit and over every glob of the schema's own cases, accepted and refused, with a few more, pins that the old spelling fails with `v` and the new one compiles with `u` and `v`, and that docs/05 §3.3 quotes the new source. `packages/service/test/tools/tools.test.ts` walks the JSON Schema of every agent tool (`asSchema(tool.inputSchema).jsonSchema`, what the AI SDK hands the provider as `parameters`), finds `search_files/properties/glob` and compiles every `pattern` with `u` and `v`; both tests failed against the old spelling (`Invalid character in character class` with `v`). The walk finds no other pattern: `PROJECT_ID_PATTERN` (`[a-z0-9-]`, also refused by `v`) appears only in output schemas, which are not sent, so it is unchanged.
- docs/05 §3.3: the class it quotes stays true; one sentence gives the escaped spelling the JSON Schema carries and why.
- Rule 10: no test or constant pins the tool definitions' bytes (only `prompts/system.md` is pinned, by version hash, and is unchanged); `request.test.ts` and the tool-set test compare two renders, not a recorded value. The tool schema's bytes change once, with this task, and are the same on every request after it; the provider's caches of the old prefix no longer serve.
- **Supervised loop, 2026-12-01** (implementer Claude Opus 5.5, effort high, one pass; reviewer Codex `gpt-6.2-astra`, reasoning effort high, one pass; about 15 minutes). The review found one gap in a test, which the supervisor closed: the comparison of the two spellings did not run over every glob of the schema's own cases (`[]`, `[a`, `*.{ts`, `{a,{b}}`, `a/../b`, `!/etc/*`, the 100-character boundary); the two lists are now shared by both tests. Two wordings followed the review: the document and the source comment no longer say which character the provider refused, since the provider named the whole expression, and the notes no longer count cache misses.
- **The provider's answer (criterion 4).** The new spelling sent alone to each endpoint of `meta/muse-ember` on OpenRouter (Google, Meta): HTTP 200 and a tool call from both. Then the local stack, an image built from this branch, that model, the owner's snapshot: cases S2 and S3 of `askfolio eval` pass, S3 with 18 tool calls. About 0.01 USD.
- **The spelling of the task's notes was not enough.** `^[A-Za-z0-9_.*?{},/!\[\]-]+$` is what the trial had sent and the provider had accepted, but ECMAScript's `v` flag refuses it too; criterion 1 asked for `v`, so the implementer escaped every class syntax character, and that spelling is the one checked above.
- Not done here, noted in task 43: the calls that forbid tools (`tool_choice: "none"`) on a provider without that mode, the routing options and the choice of model.
