# 03 — Duplicated helpers: service, shared, state, widget

**Status:** done
**Depends on:** 02
**Human required:** no
**Size:** M

Read `00-overview.md` first.

## Goal

Each small helper that exists in several copies in `packages/service`, `packages/shared`, `packages/state`
and `packages/widget` gets one definition, placed where its concept lives. No behaviour changes.

## Governing documents

- `AGENTS.md`: dependency direction (who may import whom), "what `state` imports from `shared` also runs
  inside Convex: keep it free of Node built-ins", "never redefine a shared shape locally"
- `docs/08-widget.md` section 12 (size budget of the widget)

## Scope

### In

**Service**

- `errorClassOf`: six identical private copies (`src/agent/loop.ts`, `src/chat/turn.ts`,
  `src/job-offer/phases.ts`, `src/job-offer/run.ts`, `src/validation/observe.ts`,
  `src/validation/rewrite.ts`), plus the same expression written inline in `src/routes/chat.ts` and
  `src/routes/job-offer.ts`. `@askfolio/state` exports `errorClassOf`, and `src/state/` already imports it.
  Use that export everywhere. The only difference is the log value for a thrown object that is not an
  `Error` (`"object"` becomes the constructor name): accepted.
- `retryAfter` (the `Retry-After` header builder): `src/routes/chat.ts`, `src/routes/job-offer.ts`,
  `src/routes/sessions.ts`. One definition.
- `utcDay` in `src/state/clock.ts` only forwards to the shared `utcDayOf`; half of the service already
  calls `utcDayOf` directly. Call `utcDayOf` everywhere and remove the wrapper.
- `codePoints` in `src/validation/precheck.ts` duplicates the shared `codePointLength`.
- `deepFreeze` in `src/snapshot/version.ts` duplicates the one of `packages/shared/src/env-rules.ts`:
  export the shared one and use it.
- `src/validation/policy.ts`: `judgeApplies(p)` is `privateIdsOfTurn(p).length > 0`, and two callers
  (`src/chat/turn.ts`, `src/job-offer/run.ts`) spell that expression out. Keep one way.
- `src/validation/precheck.ts`, the `judge_address` pattern list: nine patterns end with the same long
  directive suffix pasted verbatim. Build them from one named source string. The flags of the resulting
  expressions, what they match and the linear-time test must not change.

**Shared**

- The `superRefine` that refuses a duplicated project id is written twice in `src/snapshot.ts`
  (`AskfolioConfigSchema.projects` and `ResolvedManifestSchema.projects`): one function.
- `AdmissionLimitSchema` (`src/state-store.ts`) and `ErrorLimitSchema` (`src/errors.ts`) declare the same
  literal: use `ErrorLimitSchema` in the admission refusal.
- `HOUR_MS` and `DAY_MS` are private in `src/state-store.ts` and in `src/limits.ts`, and restated in
  `packages/state/src/rules/windows.ts`: one exported pair.
- `EVAL_DEFAULT_ORIGIN` and `EVAL_DEFAULT_SERVICE_URL` (`src/limits.ts`) must equal the development
  defaults of `src/config.ts` and the port default, but are independent literals: derive them. In
  `src/config.ts`, the fallback `?? ["openai-compatible"]` restates `CONFIG_DEFAULTS`.
- `Sha256Schema` is private in `src/snapshot.ts` and redefined in the CLI (`src/eval/grading.ts`,
  `src/cards/local/prepared.ts`, inline in `src/build/card-record.ts`): export it and use it there.
- Lines split on LF with the CR stripped: `linesOf` in the service's `precheck.ts`, `linesOf` in the CLI's
  `cards/validate.ts`, `textLines` in the CLI's `scan/builtin.ts`. One function in `src/text.ts`.
- ISO time without milliseconds (`isoSeconds`): `packages/cli/src/build/orchestrate.ts`,
  `packages/cli/src/cards/local/prepare.ts`, `packages/service/src/routes/sessions.ts`,
  `packages/shared/src/node/fixture.ts`, and inline in `packages/cli/src/pin.ts` and `src/git.ts`. One
  function next to `utcDayOf`.
- `nextUtcMidnight`: `packages/state/src/rules/windows.ts` and `packages/widget/src/usage.ts`. One
  definition in shared, used by both.

**State**

- `parse` in `src/memory.ts` and `input` in `src/convex-store.ts` have the same body; the structural type
  `Schema<T>` is declared three times (those two and `convex/lib/parse.ts`). One helper and one type.
- `CursorSchema` in `src/convex-store.ts` re-implements `safeParse` by hand for `{ cursor: string | null }`.
  Use a Zod schema (in shared if the CLI pager and the validator test need the same shape).

**Widget**

- `src/storage.ts` re-implements the token and limits checks of `src/session.ts` and recomputes
  `LIMIT_KEYS`: export the checks from `session.ts`, use them in both guards, and let `Session.restore` make
  the only copy.
- The scope's display name is built in `src/chat-view.ts` (`scopeName`) and again in `src/lifecycle.ts`
  (`#scopeName`): one function.
- `src/lifecycle.ts` rebuilds the `jobOffer.errorSize` and `jobOffer.errorTooLong` labels inline for the
  service's `413`, while `offerLabel` in `src/job-offer-view.ts` already builds them from an `OfferProblem`.
- `SIGNATURE_WINDOW = 1024` in `src/upload.ts` restates the shared `PDF_SIGNATURE_WINDOW_BYTES`.
- `src/report-view.ts` re-implements `make` of `src/dom.ts`; `src/sources.ts` uses raw `createElement`
  where its siblings use `make`.

### Out

- `isObject`, written in several packages with different guard types: left.
- The duplicated helpers of the CLI: task 04.
- Moving `Copy` out of `chat-view.ts`, `truncateCodePoints` with its two signatures, the two
  `parsePromptFile`: left.
- Test helpers: task 10.

## Acceptance criteria

1. Each helper above has one definition; `rg` for each name shows no second copy.
2. No new module named `utils`, `helpers` or `common` is created in source; each function sits in the module
   of its concept.
3. Nothing added to the modules `packages/state` imports from `@askfolio/shared` uses a Node built-in
   (`scripts/check-deps.mjs`, run by `pnpm lint`, stays green).
4. The widget stays under its size budget and `askfolio-client.d.ts` is unchanged.
5. The `judge_address` tests of `packages/service/test/validation/` pass without edit, the linear-time test
   included.
6. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- The shared root entry is browser-safe and zod-free where the widget needs it (`docs/08` section 12):
  a time helper added for the widget goes in a zod-free module, as `sse-parser.ts` and `scope-grammar.ts`
  already are.
- A helper that moves keeps its name unless two names existed for one thing.

## Execution notes

**Done.** Every item of "Scope / In":

- Service: the six private `errorClassOf` copies and the inline expressions of `routes/chat.ts` and
  `routes/job-offer.ts` now call `errorClassOf` of `@askfolio/state`, and so does the same inline
  expression in `src/app.ts` (`internalError`), which the task did not list. `retryAfter` is
  exported once from `src/http-errors.ts` (next to `Rejection`). `utcDay` is gone; its four callers
  call `utcDayOf`. `codePoints` is replaced by `codePointLength`. `deepFreeze` of `env-rules.ts` is
  exported from the shared root and used by `snapshot/version.ts`. The two callers of
  `privateIdsOfTurn(…).length > 0` call `judgeApplies`. The nine `judge_address` patterns that end
  with the same directive are built by `addressThenDirective` from `DIRECTIVE_AFTER_ADDRESS`; the
  `source` and flags of all 22 expressions were compared with the former literals and are
  byte-identical, and the `judge_address` tests pass without edit.
- Shared: `refuseDuplicateProjectIds` (in `snapshot.ts`) is used by both project arrays.
  `AdmissionLimitSchema` is removed; the admission refusal uses `ErrorLimitSchema`. A new zod-free
  module `src/time.ts` holds `HOUR_MS`, `DAY_MS`, `utcDayOf` (moved from `state-store.ts`),
  `isoSeconds` and `nextUtcMidnight`; `state-store.ts`, `limits.ts`, the state rules, the service,
  the CLI (`build/orchestrate.ts`, `cards/local/prepare.ts`, `commands/project-remove.ts`, `pin.ts`,
  `git.ts`), `node/fixture.ts` and the widget (`usage.ts`, `client.ts`, `lifecycle.ts`) use them.
  `EVAL_DEFAULT_SERVICE_URL` is derived from the port default in `limits.ts`; `EVAL_DEFAULT_ORIGIN`
  moved to `config.ts`, as `DEVELOPMENT_DEFAULTS.ASKFOLIO_ALLOWED_ORIGINS` (`limits.ts` cannot import
  `config.ts`, which imports it). The providers fallback reads `CONFIG_DEFAULTS`. `Sha256Schema` is
  exported and used by the CLI's `eval/grading.ts`, `cards/local/prepared.ts` and
  `build/card-record.ts`. `linesOf` is in `src/text.ts`, used by the service's pre-check, the CLI's
  card validation and the CLI's built-in scan (`textLines` is gone: one name for one thing).
- State: `parseInput` and the `Schema<T>` type live in a new `src/input.ts` (not exported from the
  package root); `memory.ts` and `convex-store.ts` use `parseInput`, `convex/lib/parse.ts` uses the
  type. The hand-written cursor check is replaced by `QuestionLogCursorSchema` in shared
  (`state-store.ts`): `@askfolio/state` has zod as a development dependency only.
- Widget: `session.ts` exports `isSessionToken` and `isSessionLimits`, used by `isSessionResponse`
  and by the stored-session check of `storage.ts`, which no longer copies the limits
  (`Session.restore` makes the only copy). `scopeName` of `chat-view.ts` is exported and used by
  `lifecycle.ts`. The `413` labels come from `offerLabel`. `upload.ts` uses
  `PDF_SIGNATURE_WINDOW_BYTES`. `report-view.ts` and `sources.ts` build their nodes with `make`.

**Differences accepted, as the task allows or because no real input reaches them:**

- `errorClassOf` logs the constructor name, not `"object"`, for a thrown non-`Error` object (accepted
  by the task); for an `Error` whose `name` is empty, the two route expressions now log the
  constructor name instead of an empty string.
- `isoSeconds` of the fixture took the first 19 characters; the shared one removes the
  milliseconds. Same output for every year from 0 to 9999.
- `nextUtcMidnight` of the widget used `Date.UTC`; the shared one uses the arithmetic of the state
  rules. Same result for every non-negative time.
- `Sha256Schema` carries the message `must be lowercase hex SHA-256` where the CLI copies used zod's
  default message. Nothing prints it: `run.json` and `prepare.json` errors are reported with fixed
  texts, a card record that fails is ignored, and `verdicts.json`, whose issues are printed, checks
  `questionsSha256` as a plain string. `verdicts.schema.json` carries no messages.
- `QuestionLogCursorSchema` is strict, where the hand-written check ignored other keys; the only
  caller passes `{ cursor }`.
- The stored session returned by `SessionPersistence.read` keeps its `limits` object as read; its
  only consumer, `Session.restore`, copies the known keys.

**Size of the widget.** `askfolio-chat.js` is 37,884 bytes gzipped, 52 bytes less than after the
previous change (37,936), and still 3 bytes over the validated threshold of 37,881, within the
2,048-byte margin: the threshold is left as it is.

**Follow-ups noticed, not done:**

- `linesOf` of `packages/cli/src/build/card-diff.ts` is a different function under the same name
  (no CR removed, a trailing empty line dropped): a rename would make `rg linesOf` unambiguous.
- `src/pipeline.ts` and `src/state/usage.ts` of the service build `{ "Retry-After": … }` inline;
  they could call `retryAfter`.
- `#offerInput` in the widget's `lifecycle.ts` builds the `jobOffer.errorTooLong` label inline too;
  it could call `offerLabel`.
- The duplicate-project-id message is written again in the CLI's `commands/project-add.ts`.
- Several service tests restate `HOUR_MS` and `DAY_MS` locally (test helpers, task 10).
