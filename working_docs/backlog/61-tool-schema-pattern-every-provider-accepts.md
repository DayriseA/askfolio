# 61 — A tool parameter pattern every provider accepts
**Status:** in-progress
**Depends on:** 60
**Human required:** no (the owner agreed to the task on 2026-12-01; one paid check of a fraction of a cent by the supervisor; no production push, see task 43)
**Size:** XS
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
- The tool schema is part of the request's prefix (rule 10): it changes once, with this task, which costs one cache miss per deployment and nothing else. Say in the execution notes whether any pinned hash or version of the tool definitions had to follow.
- No real provider in tests.
## Execution notes
