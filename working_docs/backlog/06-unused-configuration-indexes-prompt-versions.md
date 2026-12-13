# 06 — Unused configuration, Convex indexes, mirrored prompt versions

**Status:** todo
**Depends on:** 05 (number order)
**Human required:** no
**Size:** S-M

Read `00-overview.md` first.

## Goal

Remove three kinds of declared-but-unused contract surface. Unlike tasks 01 to 05, each of these touches a
contract (configuration validation, the Convex schema, the shared constants), so each is its own commit and
updates its owning document.

## Governing documents

- `docs/10-configuration-reference.md` sections 1 and 2, `docs/07-maintainer-cli.md` section 1.3
- `docs/05-agent-runtime.md` section 8.1 (tables and indexes) and 8.3 (compatibility of the functions)
- `docs/11-scope.md` (what `@askfolio/shared` holds), `docs/02-architecture.md` section 12 (versioning)
- `AGENTS.md`: "Version and releases", rule 11

## Scope

### In

**A. Variables the CLI validates and never reads** (commit 1)

- `ASKFOLIO_LLM_TIMEOUT_MS` and `ASKFOLIO_LLM_MAX_RETRIES`: `parseCliConfig` reads and range-checks them for
  the API-grader commands (`CLI_LLM_VARIABLES`, `CliLlmConfig.llmTimeoutMs`, `llmMaxRetries` in
  `packages/shared/src/config.ts`), but no CLI source reads the two fields: the grader uses its own fixed
  constants (`packages/cli/src/eval/grader.ts`). An out-of-range value in the `.env` the CLI shares with the
  service makes `eval --grader api` fail for a value it ignores. Remove them from the CLI's variables and
  config type.
- `ASKFOLIO_ENV`: the CLI parses it for every command (`commonRules`, `CliConfig.env`) and nothing in the
  CLI reads it; production rules apply to the service only. Move it to the service schema and drop `env`
  from `CliConfig`. The CLI then treats it like any other service variable.
- Documents: `docs/10` section 1 lists `ASKFOLIO_ENV` under "Both components": move it to the service's
  section, with the scope column of the two LLM variables corrected. `docs/07` section 1.3 lists the
  variables of the API-grader commands: it omits `ASKFOLIO_LLM_PROVIDER_OPTIONS`, which the grader does use.
- Tests: the expectations of `packages/shared/test/config.test.ts` and `config-docs.test.ts`.

**B. Three Convex indexes no query uses** (commit 2)

- `conversations.by_session_id`, `spend_ledger.by_day`, `question_log.by_day`
  (`packages/state/convex/schema.ts`). Confirm with a search of every `withIndex` call that none reads
  them, then remove them from the schema, from `packages/state/test/convex/schema.test.ts` and from the
  index list of `docs/05` section 8.1.
- Removing an index changes nothing a function accepts or returns, so it is compatible with the running
  image. It takes effect at the owner's next `askfolio push`.

**C. Prompt-version constants that only tests read** (commit 3)

- `SYSTEM_PROMPT_VERSION`, `RUBRIC_VERSION`, `JOB_OFFER_PROMPT_VERSION` and `EVAL_GRADER_PROMPT_VERSION`
  (`packages/shared/src/versions.ts`): no source reads them; the version of each prompt comes from its
  front matter at run time. Tests assert front matter equals constant, then constant equals literal, in up
  to three files, so a prompt bump means about five edits that only prove each other.
- Remove the four constants and the assertions on them. Keep, in the package that ships each prompt, one
  assertion that the loaded version equals the literal: that is the line a reviewer expects to see change
  with a bump.
- Keep `SUPPORTED_FORMAT_VERSIONS` and `CARD_PROMPT_VERSIONS`, which source code uses.
- `docs/11-scope.md` lists the version constants among what shared holds: update the sentence.

### Out

- Wiring the two LLM variables into the grader instead of removing them: not wanted.
- Any change of a prompt file or of a prompt's version.
- The two front-matter conventions (service `version: system-v7`, CLI `id` plus an integer): left.
- `visitorBudgetUsd` and the fields tied to the 0.1.0 image: task 07.

## Acceptance criteria

1. With `ASKFOLIO_LLM_TIMEOUT_MS=abc` or `ASKFOLIO_ENV=Production` in the environment, a CLI command no
   longer exits with a configuration error; the service still refuses both at startup. Each has a test.
2. `docs/10` still matches the schemas: `config-docs.test.ts` passes.
3. No `withIndex` call names a removed index; the schema test lists the remaining indexes.
4. The committed `packages/state/convex/_generated/` is still in step with the modules (its content derives
   from the schema by type, so no regeneration is expected; say so in the execution notes if it differs).
5. Each prompt has exactly one test that pins its loaded version to a literal.
6. The version rule is applied: part A changes how the CLI validates its configuration, so the repository
   moves to the next minor if it still states a patch of the last release, in every place `AGENTS.md`
   lists, and `CHANGELOG.md` gains one line per part that an operator can observe (A and B).
7. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- `packages/service/test/image.test.ts` checks that one version is stated across every manifest, the demo
  and the Dockerfile's `ASKFOLIO_VERSION`: move them together.
- No action on a deployment. The Convex change ships with the next push, functions first.

## Execution notes
