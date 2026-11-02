# 27d — Widget size: a trigger threshold instead of a fixed cap
**Status:** done
**Depends on:** 27c
**Human required:** no
**Size:** S
## Goal
The widget's weight is measured on every build and every increase is a visible, owned decision, without an arbitrary hard cap. `docs/08` §12 says "`dist/askfolio-chat.js` ≤ 40 KB gzipped … The build fails above the budget". The 40 KB figure came from the initial specification without a written justification. It led to the removal of zod and DOMPurify from the widget (S84 (a)); those removals stay (client-side zod duplicated the service's validation, and the token renderer is safe by construction). The widget weighs about 36.6 KB gzipped today. The owner's decision: no arbitrary cap; every weight increase is weighed (pros, cons, cheaper alternatives) and owned; the automatic measurement stays, because increases usually arrive as side effects nobody sees (importing `SseParser` once pulled in all of zod, about 30 KB). After this task the build always prints the gzipped size and fails when it exceeds the last validated threshold by more than 2 KB; raising the threshold is a normal, documented decision taken in the same commit as the increase, with one justification line.
## Governing documents
- `docs/08-widget.md` §9 (sanitiser decision), §12 (size and performance budget), §15 (automated tests)
- `docs/02-architecture.md` §13 (owning documents)
- `00-spec-feedback.md` S84 (a)
- Task 22 (`check-size.mjs`, acceptance criterion 9), task 23 (acceptance criterion 7)
## Scope
### In
- `docs/08` §12: the fixed cap replaced by a trigger threshold, recorded as a "Decision (this document):"; §9's rationale wording adjusted where it names the budget.
- A versioned threshold file in the widget package, machine-readable and human-readable, documented, seeded with the current size as the first validated threshold and its justification (the S84 (a) choices).
- `packages/widget/scripts/check-size.mjs`: always prints the gzipped size and the threshold; fails above the threshold plus 2 KB with a message that says how to raise the threshold; rejects a malformed threshold file.
- Tests of `check-size.mjs`: under the threshold, within the 2 KB margin, above it (clear message), a raised threshold, a malformed file; the build test checks the real bundle against the real file.
- S84 (a): a note that the 40 KB figure is no longer a rule. Other mentions of the 40 KB budget in the docs, the backlog, the tests and code comments updated consistently; recorded command output in past execution notes stays as it is.
### Out (explicitly deferred to which task)
- Any change to the widget's code or dependencies (zod and DOMPurify stay out): none.
- A size check of other packages: none.
- Production: 28.
## Deliverables
- `packages/widget/size-budget.json`, `packages/widget/scripts/check-size.mjs`, `packages/widget/test/check-size.test.ts`, `packages/widget/test/build.test.ts`.
- `docs/08` §9 and §12, S84 (a), comments that name the 40 KB budget, tasks 22 and 23 annotated.
## Acceptance criteria
1. `pnpm --filter @askfolio/widget build` prints the gzipped size and the validated threshold, and passes with the seeded threshold.
2. The size check passes under the threshold and within the 2 KB margin, fails above it with a message that names the threshold file and how to raise it, uses the last validated entry after a raise, and fails on a malformed threshold file.
3. No document, task file, test or comment still states 40 KB as a rule: the remaining mentions are recorded output, past execution notes, the history of S84 (a), the decision that retires it, and the criteria of tasks 22 and 23, annotated as superseded.
4. Baseline lint, typecheck, test and build pass.
## Verification
```bash
pnpm --filter @askfolio/widget test check-size build          # container
pnpm --filter @askfolio/widget build                          # container: prints size and threshold
rg -n -i "40 ?KB|40 \* 1024|40960|40 960" docs working_docs/backlog packages --glob '!**/node_modules/**' --glob '!**/dist/**'   # container: only recorded output and history
pnpm lint && pnpm typecheck && pnpm test && pnpm build       # container
```
## Execution notes
- Task created by the supervisor from the owner's decision on the widget size budget (no arbitrary hard cap; the measurement stays; every increase weighed and owned), on branch `backlog/27d-widget-size-threshold` from `dev`. Row 27d inserted after 27c; task 28 now depends on 27a, 27b, 27c and 27d.

### What was done
- `packages/widget/size-budget.json` (new): JSON, `$comment` lines that document the format and the rule, and `thresholds`, a list of entries `{ bytes, date, justification }` whose last entry is the validated threshold; raising (or lowering) appends an entry, past entries are never edited. Seeded with 36 628 bytes (the current gzipped size, zlib level 6), dated 2026-11-02, justified by the S84 (a) choices (no zod at runtime, about 35 KB; no DOMPurify, 27.3 KB with `marked`; the token renderer is an allowlist by construction).
- `packages/widget/scripts/check-size.mjs`: reads the threshold file (`--budget <path>` for tests, default the package's), rejects a malformed one (invalid JSON, empty `thresholds`, an entry without a positive integer `bytes`, a `YYYY-MM-DD` `date` or a one-line non-empty `justification`), always prints the size, the validated threshold with its date and the failing limit; passes up to threshold + 2048 bytes (a note when over the threshold within the margin, and a note to lower the threshold when the size is more than 2 KB under it); above, exits 1 with the overshoot and the entry to append to `size-budget.json`, naming what the justification must say. `--limit` is gone. The margin is a constant of the script (the documented rule), not a field of the file, so the file cannot widen it.
- Tests: `test/check-size.test.ts` (new, 19 tests, a synthetic bundle and threshold files under `os.tmpdir()`): under, at, far under, within the margin, exactly at and one byte past the margin, above (message checked), a raised threshold (the last entry wins), a lowered one, eight malformed files, a missing file, and the package's own file well formed. `test/build.test.ts`: the real bundle passes the real `size-budget.json` (the `--limit` test moved to the new file).
- Docs: `docs/08` §12 rewritten (size printed, threshold + 2 KB, raising in the same commit with a justification line) with a "Decision (this document):" retiring the 40 KB rule; the zod decision of §12 and the DOMPurify decision of §9 now give their weights instead of "close to the budget". S84 (a): note that the 40 KB figure is no longer a rule. Tasks 22 (scope, criterion 9, verification comment) and 23 (criterion 7, verification comment): annotated as superseded by 27d. `packages/widget/src/stream.ts` comment updated. The README intro line now says 25 to 27d run without a human.

### Decisions and feedback items
- S84 (a) choices kept and used as the first justification. No new spec item: the owner's decision is recorded in `docs/08` §12; the implementer's choices (JSON format, last entry as threshold, margin in the script, the "lower it" note) are stated there and in the file's `$comment`.

### Deviations
- None. The widget's code and dependencies are unchanged (the bundle is byte-identical: 36 628 bytes before and after).

### Verification
- Container: `pnpm --filter @askfolio/widget test check-size build` 2 files, 24 tests passed; `pnpm --filter @askfolio/widget build` printed `askfolio-chat.js: 36628 bytes gzipped (35.8 KB); validated threshold 36628 bytes (2026-11-02), the build fails above 38676 bytes`; with a 34 000-byte test threshold the check exited 1 with "2628 bytes (2.6 KB) over the validated threshold, 580 bytes past its 2048-byte margin" and the entry to append.
- `rg` for 40 KB mentions: only this task file, recorded output (task 22, 23 execution notes, `acceptance/e2e-report.md`), S84 (a)'s question, the retiring decision of `docs/08` §12 and the annotated criteria of tasks 22 and 23.
- Baseline lint (biome 435 files, dependency check), typecheck, test (shared 279, state 273, widget 215, cli 552, service 808) and build: all pass. Edited docs checked: no raw control byte, no CR.

### Follow-ups
- None.

### Review
The independent review approved with fixes, all fixed in one commit: (1) `readThreshold` refuses a date earlier than the previous entry's; an equal date is allowed (supervisor's arbitration: two raises on one day are legitimate); (2) impossible dates such as `2026-13-45` or `2026-02-30` are refused (the date must round-trip through `Date`); (3) nit: `runCheck` of `build.test.ts` lost its unused parameter. New test rows: an impossible date, an impossible day of the month, a decreasing date (fails), two entries on the same day (passes). After the fix (container): biome check, widget typecheck, widget test 12 files, 219 tests passed, and the widget build (36 628 bytes, threshold 36 628) pass.
