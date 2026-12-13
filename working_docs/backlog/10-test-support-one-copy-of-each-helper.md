# 10 — Test support: one copy of each helper

**Status:** todo
**Depends on:** 08
**Human required:** no
**Size:** M

Read `00-overview.md` first.

## Goal

Test helpers and fixtures that were copied from one test file to the next get one definition, in the
helpers module their suite already has. This task moves and merges support code only: no test is added,
removed or renamed, and no assertion changes. Tasks 11 to 13 do that.

## Governing documents

- `AGENTS.md`: "Tests" (what automated tests never call), the dependency direction
- `packages/state/package.json` and `packages/state/test/testing.ts`: the existing pattern of a test-only
  subpath, exported under the `askfolio-source` condition and never shipped

## Scope

### In

**Across packages**

- `packages/cli/test/docs.ts` and `packages/shared/test/docs.ts` are identical apart from one function
  (`readDoc`, `section`, `tableRows`, `splitRow`, `fencedBlocks`); the widget has its own `readDoc` in
  `test/transcripts.ts`, four `section(start, end)` helpers (`copy-and-theme.test.ts`,
  `headless-guide.test.ts`, `integration-guide.test.ts`, `transcripts.ts`) and two table-row parsers. Give
  `@askfolio/shared` a test-only subpath built like state's `./testing` (source only, not in the shipped
  files, not in the image) holding the document readers, and use it from the cli, shared and widget tests.
  `transcripts.ts` keeps only its transcript parser.
- The temporary directories that make a read-only tree writable again, and `makeReadOnly`:
  `packages/service/test/helpers.ts` (exported), `packages/service/test/tools/helpers.ts` (a private
  duplicate), `packages/shared/test/built-package.test.ts` and `validate-snapshot.test.ts` (identical to each
  other). One definition, in the same shared test-only subpath.

**Service**

- `useToolSnapshot` (`test/tools/helpers.ts`) and `useAgentSnapshot` (`test/agent/helpers.ts`) are the same
  function with another project list; `useChatSnapshot` (`test/chat/helpers.ts`) is an alias. One function
  taking the projects.
- `AGENT_FIXTURE_PROJECTS` and `TOOL_FIXTURE_PROJECTS` rebuild by hand what the shared fixture already
  offers as `fixtureProjects({ withPrivate: true })`.
- `userTexts` is copied in `test/job-offer/route.test.ts`, `parse-failures.test.ts` and
  `structured-phases.test.ts`, with `REPAIR`, `RESULT_SHAPE` and the `ANSWER_MARKER` pattern copied in the
  last two: move them to `test/job-offer/helpers.ts`.
- `unusedFetch` in `test/agent/failover.test.ts` duplicates the one of `test/agent/helpers.ts`.
- `TODAY` is declared in three degraded-mode test files and `remoteTotal` in two, in two versions; with the
  `memoryTurn`, `spend` and `turn` builders they belong in `test/state/degraded-harness.ts`.
- The two bypass corpora (`SPARSE_PYTHON` in `test/validation/helpers.ts`, `SPARSE_CODE` and a paraphrase
  that restates `BYPASS_EN` in `test/validation/judge-address.test.ts`): one corpus.

**State**

- `rejection` is copied in `test/convex/functions.test.ts`, `test/convex/guard.test.ts` and
  `test/http-caller.test.ts`.

**CLI**

- Three git runners with a fixed identity: `git` (`test/helpers.ts`), `gitAt`
  (`test/cards/local/fixture.ts`, adds fixed dates) and `plumbing` (`test/build/fixture.ts`, adds one
  config flag). One runner with options.
- `writeTree`, `repoWith` and `commitFiles` exist in `test/build/build.test.ts` and in
  `test/cards/local/fixture.ts`.
- `cliRun` (`test/build/build.test.ts`) and `runCli` (`test/push/fixture.ts`) restate `cli` of
  `test/helpers.ts`; `runCli` of `test/eval/fixture.ts` adds a clock and services that `cli` could take as
  options.
- `test/build/fixture.ts`, `lockFor`: it writes `card-${tier}@3`; the prompts are at version 5. Use the
  current version constant.

**Widget**

- The one-line SSE frame encoder `frame(event, data)` is defined in ten test files (plus `sse` in
  `markdown.test.ts`); the "complete chat answer" builder in eight, with small variations; the writable SSE
  response (`controlledSse`) in two and written inline twice in `turns.test.ts`; a minimal valid job-offer
  report in five. Add them once to `test/helpers.ts` and import them. Keep the purpose-built `FULL` report
  of `report.test.ts`.
- `fakeService` (`test/client-helpers.ts`) is a near copy of `stubFetch` (`test/helpers.ts`), and exists
  only because `SESSION_OK` carries an expiry in the past, which the element never reads. Give `SESSION_OK`
  a future expiry, keep one router, make `stubFetch` a thin wrapper around it. Three tests write
  `SESSION_OK` out field by field (`session.test.ts` twice, `api.test.ts`): use a spread.
- `crossing` (`midnight.test.ts`, `client-midnight.test.ts`), `captureScripts` (`turnstile.test.ts`,
  `client-dom.test.ts`, and inline in `session.test.ts` and `client-transport.test.ts`), `settle` (three
  files), `get` and `body` (`transcripts.test.ts`, `client-transcripts.test.ts`), and the "Turnstile that
  never answers" override (four files).

### Out

- The four `test/setup.ts` files (one per Vitest project) and their differing strictness: left.
- Moving the snapshot fixture builder out of `@askfolio/shared/node`: a development script imports it from
  the built package; left.
- The three fake clocks, one per package: each follows its package's clock contract.
- Any test added, deleted, renamed or moved between files; any assertion changed: tasks 11 to 13.

## Acceptance criteria

1. Each helper above has one definition per suite (or one in the shared test-only subpath when two packages
   need it); `rg` for each name shows no second copy.
2. The new test-only subpath of `@askfolio/shared` is not part of the published files, of the built `dist/`
   or of the service image; `packages/shared/test/package.test.ts`, `built-package.test.ts` and
   `packages/service/test/image.test.ts` pass.
3. `scripts/check-deps.mjs` (run by `pnpm lint`) stays green: no package gains a forbidden dependency.
4. The number of tests per package is the same before and after (compare the Vitest summaries and put both
   in the execution notes).
5. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm test' > /tmp/before.txt   # on the starting commit
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- Widening `SESSION_OK`'s expiry changes a fixture many widget tests share: run the widget suite right
  after that step, before the other merges.
- The widget may import `@askfolio/shared` but nothing from `service`, `cli` or `state`; its tests follow
  the same rule.

## Execution notes
