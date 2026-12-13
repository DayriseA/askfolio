# 02 — Dead code: CLI, widget, scripts, repository configuration

**Status:** done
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

Done: every item of "Scope / In", except the two below that stayed. No behaviour change.

- **CLI.** `Grader.model`, the `modelId` option of `createGrader`, and the model parameter of
  `graderOf` and `verdictGrader` are removed, along with the arguments callers and tests passed.
  `cards/index.ts` is deleted, and `orchestrate.ts` imports from `card-key.js`. The re-exports and
  `export` keywords listed are removed. In `scan/index.ts` the re-exports nobody imports through
  are dropped: `AllowedFinding`, `ScanKind`, `RuleMatch`, `TextScan`, `TextScanOptions`,
  `ScannerStatus`, `ScanWarning`, `writeScanReport`, `BUILTIN_RULES`, `previewOf`. Also removed:
  the `Output.verbose` getter; the second `guardStream` in `guide`; `FilesStageResult.id`,
  `.commit` and `.warnings`; `analyzeFile`'s `cap` is now a `number`; the `try/catch` around
  `join("")`; `FilesKeyInput.filterRulesVersion`; `"*.csproj"` in `MANIFESTS`; the `try/catch`
  around `readProjectMeta`. `checkLocalTarget` now returns `void`. `GitleaksRun` takes `root` in
  place of `read`/`readReport`, and the report reader moved from `scan/index.ts` into
  `gitleaks.ts`. `Target`'s `fly` variant carries `baseImage` and `flyConfig`, so the two
  `throw new Error` are gone. `spawnGit` lost its `extraEnv` parameter.
- **Widget.** The `memory` and `view` getters are removed. `Session.onChange` is `() => void`, and
  its subscriber already reads `snapshot()`. In `health.ts`, `?? "ok"` is gone and
  `HealthResult.level` is `BudgetLevel | null`: it is always present, and `null` only when there
  is no usable response. That holds for the two results `lifecycle.ts` builds from a refusal too,
  which now say `level: null`. The `?? null` of its readers is gone. `validPayload` is a type
  guard, so the two `isObject(data)` re-tests are removed. The listed exports lost their `export`
  keyword.
  `ObservedAttribute`, which nothing used once it was no longer exported, is deleted. In the
  scripts, the exports nobody imports and the main-module guards of `check-size.mjs` are removed.
- **Scripts and configuration.** `judge-smoke.mjs` is deleted (nothing referenced it). The
  job-offer sample checks of the readiness check are removed with their constants, and so is the
  matching sentence of the `workspace` row in `deploy/OWNER-ENVIRONMENT.md`. The ignore entries
  are removed. The `exclude` of the `cli`, `service` and `state` build configurations is removed.
  `zod`, `yaml` and `marked` are pinned exactly; the lockfile changes its three specifiers only.

Stayed or done differently:

- `exclude` in `packages/shared/tsconfig.build.json` stays. Without it, the build would inherit
  `"exclude": ["src/node"]` from `packages/shared/tsconfig.json`, and `dist/node` would no longer
  be emitted.
- The main-module guard of `scripts/build-types.mjs` stays: a test imports `dependencyLines` from
  that script, and the guard keeps the import from running the build. `build.mjs` had no guard.
- `client.ts` still passes `CLIENT_HEALTH_TIMEOUT_MS` to `checkHealth`: the fetcher follows it in the
  parameter list, so dropping it would leave a positional `undefined` in its place.
- The guide test "a reader that closes the pipe (EPIPE)…" now goes through `run(["guide"], …)`,
  the path production takes, because `guide` itself no longer guards the stream.
- The samples of `judge-battery.mjs` (L01, L16, B01) are close variants of the three texts
  `judge-smoke.mjs` sent, not byte-identical copies.

Follow-ups noticed:

- `askfolio-chat.js` is 55 bytes over the validated threshold of `size-budget.json` (37,936 against
  37,881 bytes), within the 2,048-byte margin. The commit before this task was already 68 bytes
  over (37,949 bytes, built from its sources), so this change makes the bundle slightly smaller.
  Lowering the gap needs a new threshold entry, which is the owner's decision.
