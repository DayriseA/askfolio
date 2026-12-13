# 02 — Dead code: CLI, widget, scripts, repository configuration

**Status:** todo
**Depends on:** 01
**Human required:** no
**Size:** M

Read `00-overview.md` first.

## Goal

Remove from `packages/cli`, `packages/widget`, `scripts/` and the root configuration what nothing uses.
No behaviour changes.

## Governing documents

- `AGENTS.md`
- `docs/08-widget.md` section 12 (size budget), `deploy/OWNER-ENVIRONMENT.md` (readiness table)

## Scope

### In

**CLI**

- `Grader.model` (`src/eval/grader.ts`) is never read: remove the member, the `modelId` option of
  `createGrader`, the first parameter of `graderOf` and the `model` parameter of `verdictGrader`
  (`src/eval/grading.ts`), with the arguments callers and tests pass for them.
- `src/cards/index.ts`: a barrel with one consumer (`src/build/orchestrate.ts`, for `computeCardKey`).
  Import from `card-key.js` and delete the file.
- Re-exports nobody imports through: in `src/cards/local/check.ts` (`CHECK_STEPS`, `CheckError`,
  `CheckStep`, `CheckWarning`), `src/commands/eval.ts` (`caseNotes`), `src/cards/limits.ts`
  (`forbiddenPatternKey`, `forbiddenTermKey`, `holdsForbiddenTerm`), and the unused names of
  `src/scan/index.ts`.
- Exports used inside their own file only: `VALIDATION_STEPS`, `INLINE_CODE_MAX_CHARS`,
  `SYMBOL_RULE_MIN_CHARS`, `SYMBOL_MAX_SHARE` (`src/cards/validate.ts`), `CardJsonSchema`,
  `SummaryOnlyCardJsonSchema` (`src/cards/schema.ts`), `README_NAMES` (`src/cards/inputs.ts`), and in
  `src/build/orchestrate.ts`: `recheckOrFail`, `modifiedByHand`, `metaUnreadable`, `outdatedProvenance`,
  `pendingCard`. Remove the `export` keyword.
- The `Output.verbose` getter (`src/output.ts`), never read.
- The second `guardStream(stdout)` call in `src/commands/guide.ts`: `run` already guards the same stream.
- `src/build/filter.ts`: `FilesStageResult.id` and `.commit` are never read; `.warnings` is read by one
  test only.
- `src/build/encoding.ts`: `analyzeFile` takes `cap: number | null` although its only caller always passes
  a number; the `try/catch` around `chunks.join("")` guards a string length the cap makes impossible.
- `src/build/files-key.ts`: `FilesKeyInput.filterRulesVersion` is set by a test only.
- `src/build/filter-rules.ts`: the literal `"*.csproj"` in `MANIFESTS`, which `includes` never matches
  (`endsWith(".csproj")` does the work).
- `src/push/preconditions.ts`: the `try/catch` around `readProjectMeta`, which never throws.
- `src/push/target-local.ts`: the return value of `checkLocalTarget`, ignored by its caller.
- `src/scan/gitleaks.ts`: `GitleaksRun.read` and `.readReport`, injected functions with one caller and no
  test substitute.
- `src/commands/push.ts`: the two `throw new Error("fly target without its settings")`, which exist only
  because the `Target` type does not carry `baseImage` and `flyConfig` in its `fly` variant. Put them there.
- `src/git.ts`: the `extraEnv` parameter of `spawnGit`; its only caller (`src/build/archive.ts`) passes a
  variable the isolated environment it receives already sets.

**Widget**

- `SessionPersistence.memory` (`src/storage.ts`) and `PanelView.view` (`src/chat-view.ts`): no reader.
- `Session`'s `onChange(snapshot)`: the only subscriber ignores the argument; make it `() => void`.
- `src/health.ts`: the `?? "ok"` after `readBudget`, which the guard above makes unreachable; then make
  `level` non-optional on an available result and drop the `?? null` its readers needed.
- `src/stream.ts`: the two re-tests of `isObject(data)` right after `validPayload` established them.
- `src/client.ts`: `CLIENT_HEALTH_TIMEOUT_MS` passed to `checkHealth`, whose default it is.
- Exports that no other file and no test imports: `healthState`, `HealthState`, `parseRetryAfter`,
  `readFailure`, `STORAGE_VERSION`, `parseStoredSession`, `StoredSession`, `progressLabel`, `readScope`,
  `readLang`, `readLinkUrl`, `CONTACT_PROTOCOLS`, `PRIVACY_PROTOCOLS`, `ObservedAttribute`, `ComposerState`,
  `PanelHandlers`, `Params`, `OfferComposer`, `TurnstileApi`, `TurnstileRenderOptions`, `ChallengeOptions`,
  `loadTurnstile`, `ResendPlan`, `SessionOutcome`. Remove the `export` keyword.
- `scripts/build.mjs`, `scripts/build-types.mjs`, `scripts/check-size.mjs`: exports nobody imports
  (`CLIENT_ENTRIES`, `DECLARATIONS`, `MARGIN_BYTES`, `gzipSize`, `readThreshold`, `checkSize`, `reportSizes`)
  and the "is main module" guards that serve no importer. Keep `dependencyLines`, which a test imports.

**Scripts and repository configuration**

- `scripts/dev/judge-smoke.mjs`: confirm nothing references it, then delete it.
  `scripts/dev/judge-battery.mjs` without argument sends the same texts through the same client.
- `scripts/readiness-check.mjs`: the two checks of a `job-offers/offer.txt` and `offer.pdf` sample in the
  `workspace` group, with their constants; no operator document names that folder. Update the matching line
  of the table in `deploy/OWNER-ENVIRONMENT.md`.
- `.gitignore`: `data/`, and `.env.owner` (already covered by `.env.*`).
  `deploy/Dockerfile.dockerignore`: the comment that names `data/`, and `packages/state/.env.local`
  (covered by `**/.env.*`).
- `exclude: ["src/**/*.test.ts"]` in `packages/{cli,service,shared,state}/tsconfig.build.json`: no test file
  exists under any `src/`.
- Exact pins where the rest of the repository pins exactly: `zod` and `yaml` in
  `packages/shared/package.json`, `marked` in `packages/widget/package.json`. The lockfile must not change
  its resolved versions.

### Out

- The exports of `packages/widget/src/client.ts`, `markdown-entry.ts` and `index.ts` (`AskfolioClient`,
  `AskfolioChat`, `defineAskfolioChat`, `TAG_NAME`, the restated types): they are the shipped API.
- `packages/cli/src/index.ts` (tests import `CLI_EXIT_CODES` through it) and the `exports` and `files`
  fields of the CLI and widget manifests: harmless, left.
- `coverage/` and `*.tsbuildinfo` in the ignore files: conventional safety nets, left.
- `scripts/dev/state-smoke.mjs` and `scripts/dev/sse-client.mjs`: see "Deferred" in `00-overview.md`.
- A blanket pass over every export used in its own file only: only the names listed here.
- `CardsMode` and the `cards/local/` names: task 17.

## Acceptance criteria

1. Every item above is removed, or listed in "Execution notes" with the reason it stayed.
2. The widget's size check still passes and `askfolio-client.d.ts` is unchanged (the public declarations do
   not move): `packages/widget/test/client-build.test.ts` passes without edit of its expectations.
3. `pnpm-lock.yaml` resolves the same versions as before.
4. `node scripts/readiness-check.mjs tools hygiene` still runs on the host.
5. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
git diff --stat pnpm-lock.yaml        # specifiers only, no resolved version changes
node scripts/readiness-check.mjs tools hygiene
```

## Notes for the implementer

- The readiness check has tests in `packages/service/test/dev/readiness-check.test.ts`.
- The widget's three bundles are single files with no import: an export removed from a source module does
  not change them, but run the size check anyway.

## Execution notes
