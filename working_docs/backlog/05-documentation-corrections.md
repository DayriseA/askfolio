# 05 — Documentation corrections

**Status:** done
**Depends on:** none (number order only)
**Human required:** no
**Size:** S

Read `00-overview.md` first.

## Goal

Correct the places where a document says something the code does not do, says the same thing in several
places, or describes a state that is over. Documents only, plus the few code comments listed. No code
behaviour changes.

## Governing documents

- `docs/02-architecture.md` section 13 (which document owns what)
- `AGENTS.md` rule 16 (a contract of `docs/02` changes with its decision record)

## Scope

### In

**Statements that contradict each other**

- **The commit that moves the minor version.** `AGENTS.md` ("moves the minor number in the commit that
  makes it") and `docs/12-operator-guide.md` section 8.1 ("in its own commit") disagree. Reword `docs/12`
  section 8.1 to say what `AGENTS.md` says.
- **The repository layout** is drawn in `AGENTS.md`, in `docs/02-architecture.md` section 4 and in
  `README.md`, and the three have diverged in wording. Keep the full tree in `AGENTS.md`; reduce `docs/02`
  section 4 to what the anchor needs (the packages and their roles) with a pointer; keep the short table of
  the README.

**Statements the code does not match**

- `docs/08-widget.md` section 7, `waiting` row: remove "the health request or". The widget shows the waking
  label for session creation and the first turn only, and renders nothing before the first health result.
- `docs/05-agent-runtime.md` section 2.4: it says a failing step is retried in buffered mode "since nothing
  was sent". The loop (`packages/service/src/agent/loop.ts`) retries only when no text was seen in the whole
  turn, whatever the mode, which is stricter. Describe that rule. No code change. Name this choice in the
  change description so that the owner can review it.
- `docs/05-agent-runtime.md` section 2.1: "`zod@^4` … versions are pinned exactly": state the exact pin
  (task 02 pins `zod` exactly in shared).
- `docs/06-security-and-abuse.md` section 6: the rubric is said to cover "fragment assembly"; the current
  rubric states the intent instead of listing cases. Align the sentence with `docs/05` section 5.4.
- `docs/10-configuration-reference.md` section 7: "`ASKFOLIO_ALLOWED_ORIGINS` defaults to the demo page
  origins": the development default is one origin, as the table of section 2 says.
- `docs/12-operator-guide.md` section 7: "a label is lower case": `scripts/dev/judge-battery.mjs` accepts
  letters, digits, `.`, `_` and `-`.
- `docs/04-snapshot-and-manifest.md` section 4.2, stage 1: the reserved Windows names also include `COM` and
  `LPT` followed by a superscript digit, as `packages/cli/src/build/filter-rules.ts` implements.
- `docs/02-architecture.md` section 5.1: the workspace layout lists five entries; `docs/07` section 1.4 has
  the full list (`work/`, `reports/`, `evals/`, `push-state.json`, `.busy`). Point to it or complete it.
- `docs/07-maintainer-cli.md` section 2.1 and the usage string of `packages/cli/src/main.ts`:
  `--owner-email` is repeatable; show it as the other repeatable options are shown.
- `README.md`, the sentence on private projects (near line 12): it reads as if an answer about a private
  project were always rewritten or refused. A validated answer is sent as it is.

**Residue of past states**

- `docs/09-job-offer-analysis.md` section 2 and `docs/06-security-and-abuse.md` section 4.6: the version
  rules for `pdfjs-dist` 4.x and 5.x, and the word "suggested". The service pins 6.x. State the pinned major
  and its property in `docs/09` only; in `docs/06` keep the security property and point to `docs/09`.
- `docs/01-vision.md` section 8 names `docs/07` as the first-setup path; `AGENTS.md` and the README send
  operators to `docs/12`. Point to `docs/12`.

**Ambiguous references**

- `docs/14-headless-client.md`, "The preflight check of section 1.3": `docs/14` has no section 1.3; the
  target is section 1.3 of `docs/13-integration-guide.md`. `docs/14` is printed alone by
  `askfolio guide headless`, so name the document.
- `docs/04-snapshot-and-manifest.md` section 6.3, "`CARD_MAX_LISTED_ERRORS` in `limits.ts`": say
  `packages/shared/src/limits.ts` (the CLI has a `cards/limits.ts` too).

**Code comments**

- `packages/service/src/agent/events.ts`, the comment on `RuntimeErrorKind.provider_exhausted`: it describes
  the single-provider rule; the kind means that every listed provider is exhausted.
- `packages/cli/src/push/tar.ts`: the comment about "a sink that only counts for `--dry-run` sizes", which
  no caller passes. `packages/cli/src/lock-file.ts`: the header says the project commands write the file;
  `build` writes it too.

### Out

- The compatibility window of the Convex functions and the 0.1.0 paragraph of `docs/05` section 8.3:
  task 07.
- The passages about pre-release lock entries, placeholders and push records: task 08.
- Everything under "Deliberately not retained" and "Deferred" in `00-overview.md`.
- Prose style, wording and length as such.

## Acceptance criteria

1. Each item is corrected in the document that owns the statement; a second document that repeated it
   points to the owner instead of restating it.
2. Every section reference added or changed resolves to an existing heading.
3. The tests that compare documents with code or with each other still pass: `docs/12`, `docs/13` and
   `docs/14` are copied into the CLI package and compared by tests, `docs/08`'s tables are read by the
   widget tests, `docs/10` by `packages/shared/test/config-docs.test.ts`.
4. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- Several tests read documents by section heading or by table: a renamed heading or a reshaped table breaks
  them. Change sentences, keep structure.
- `docs/14`'s example and API reference are byte-compared with the reference example and the shipped
  declarations: do not touch those blocks.

## Execution notes

Every item of "Scope / In" is done; documents and the three code comments only, plus the usage string of
`init` in `packages/cli/src/main.ts`.

- `docs/12` §8.1: the minor moves "in the commit that makes it", as `AGENTS.md` says.
- `docs/02` §4 reduced to the five packages and their roles, with a pointer to the full tree of
  `AGENTS.md`; the "Tooling" line is kept. The README table is unchanged.
- `docs/08` §7 `waiting`: "the health request or" removed (`lifecycle.ts`, `#watchWaking` is called for
  session creation and the first turn only).
- `docs/05` §2.4, **choice for the owner to review**: the bullet now states the loop's rule
  (`loop.ts`, `onError`): no retry of a failed response stream once the turn has produced text, in either
  mode (the AI SDK's own retry of a failed request stays, per step); before that, a step
  whose stream fails before any output (text, reasoning or a tool call) is retried once per turn, unless
  the error is final (already retried by the AI SDK, two providers failed, exhaustion, not retryable),
  and never with `ASKFOLIO_LLM_MAX_RETRIES` 0. No code change.
- `docs/05` §2.1: `zod` 4.6.7 (the pin of every package), and `ai` 7 in place of `ai@^7`.
- `docs/06` §6: the rubric "states the intent of D8 … instead of listing cases", pointing to `docs/05` §5.4.
- `docs/10` §7: one development origin, `http://localhost:5173` (`config.ts` default).
- `docs/12` §7: a label is 1 to 32 letters, digits, `.`, `_` or `-` (`judge-battery.mjs`, `parseArgs`).
- `docs/04` §4.2 stage 1: `COM`/`LPT` followed by `¹`, `²` or `³` (`filter-rules.ts`, `WINDOWS_RESERVED`).
- `docs/02` §5.1: a sentence naming the missing entries and pointing to `docs/07` §1.4.
- `docs/07` §2.1 and the `init` usage string: `[--owner-email <email>]...`, as `build [--project <id>]...`.
- README: a validated answer is sent as it is; one that does not pass is rewritten or refused. The same
  sentence of `docs/11` ("Validation layer") says it the same way.
- `docs/09` §2: the pinned 6.x major and its property replace the 4.x/5.x version rules. `docs/06` §4.6
  keeps the security property and points to `docs/09` §2; "suggested" is gone. The T12 row of the threat
  table in `docs/06` §2 also said "pdf.js at 4.2.67 or later": now "a pinned pdf.js with no eval path".
- `docs/01` §8 points to `docs/12`.
- `docs/14` §1: "section 1.3 of the integration guide".
- `docs/04` §6.3: `packages/shared/src/limits.ts`.
- Comments: `events.ts` (`provider_exhausted` means every listed provider is exhausted, as
  `ProvidersExhaustedError`), `push/tar.ts` (the destination is a file stream), `lock-file.ts` (writers are
  `project add|update|remove`, `build` and `card prepare`).

Done differently: the `lock-file.ts` header also names `card prepare`, which writes the file when it
moves a pin (`cards/local/prepare.ts`, `preparer.pinsMoved`), besides `build`.
