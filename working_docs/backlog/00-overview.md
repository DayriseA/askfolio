# 00 — Overview of the cleanup backlog

Read this file before any task of this directory. It holds what every task shares: where the work comes
from, the rules, the order, and what was deliberately left out.

## Where this comes from

The repository was audited read-only at commit `1fa7834` (version 0.3.2, code identical to the tag `v0.3.1`)
by two independent sessions, which then compared their findings and agreed on what to do. The product
works and is in production for its owner. The goal of this backlog is a code base that reads well to someone
who opens it: no dead code, no logic written twice, no compatibility with states that no longer exist, tests
that say what they test and do not repeat each other.

It is a cleanup, not a redesign. Tasks 01 to 19 change no product behaviour unless the task says so. Tasks 20
and 21 are an annex of real functional defects found on the way; the owner decides when, and whether, to do
them.

## Owner decisions already taken

- **Support of the image of release 0.1.0 is removed.** The only deployment is the owner's production, on
  0.3.x. Task 07.
- **Formats that only a CLI older than release 0.1.0 could write are removed.** Task 08.

## Rules for every task

1. `AGENTS.md` applies in full: the non-negotiable rules, "How to make a change", the development container
   (`node scripts/container.mjs <command>`), Conventional Commits, English everywhere.
2. **Verify before you act.** File paths and line numbers are those of commit `1fa7834`; earlier tasks move
   them. Locate each item by its symbol name, and confirm the claim (no importer, identical copy, branch that
   cannot be reached) with a search of the whole repository: every package, `scripts/`, `examples/`, `docs/`,
   package.json scripts, Dockerfiles and workflows. An item that turns out to be used, or whose removal would
   change behaviour, stays as it is: list it under "Execution notes" with the reason. Do not force it.
3. **No behaviour change** unless the task's scope says so. A task that changes a contract (API, schema,
   configuration variable, CLI output, state store operation, Convex function, snapshot layout) updates the
   owning document in the same change (`docs/02-architecture.md` section 13 says which one) and follows the
   version rule of `AGENTS.md`: the first such change moves the version to the next minor in every place
   that states it, and each one adds its line to `CHANGELOG.md`.
4. **Nothing is weakened on the way.** No safeguard of the non-negotiable rules is removed, relaxed or
   bypassed to make a simplification fit: fail-closed validation, path containment, cost ceilings, the
   secret check of Convex functions, the read-only snapshot. If a simplification needs that, stop and report.
5. **Extractions stay small.** A shared function or a moved file, never a new base class, framework, generic
   "utils" module or configuration layer. Put a helper where its concept lives. When a factorisation would
   need more parameters than the copies it replaces have lines, leave the copies and say so.
6. **The code states what is.** No comment, test title, file name or document sentence mentions this
   backlog, a task number, the audit, or how the code used to be.
7. **Prompts are not touched.** No task changes the system prompt, a card prompt, the judge rubric or the
   job-offer prompt. If a change would alter the bytes sent to a model, stop and report (it would need a
   version bump and an evaluation, `AGENTS.md` "How to make a change" step 6).
8. **No live deployment.** No task acts on a Fly app or a Convex deployment. Changes of Convex functions
   reach production with the owner's next `askfolio push`.
9. **Stay in scope.** Something worth doing that the task does not list goes under "Execution notes" as a
   follow-up; it is not done on the way.
10. The whole backlog is done on the branch `cleanup-backlog`, created from `dev` for it: tasks are committed
    there one after the other, in commits per coherent step, and the branch reaches `dev` when the owner
    decides. A task is done when `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` pass in the
    container and its acceptance criteria hold. Fill "Execution notes" and set the status to `done`.

Baseline check, used by every task's "Verification":

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Order

Tasks are taken in number order. The order goes from mechanical removals to refactorings, and removes
obsolete code before the code around it is reorganised, so that nothing is tidied and then deleted.

| # | Task | Kind | Size |
|---|---|---|---|
| 01 | Dead code: service, shared, state | removal | M |
| 02 | Dead code: CLI, widget, scripts, repository configuration | removal | M |
| 03 | Duplicated helpers: service, shared, state, widget | factorisation | M |
| 04 | Duplicated helpers: CLI | factorisation | M |
| 05 | Documentation corrections | docs | S |
| 06 | Unused configuration, Convex indexes, mirrored prompt versions | contract | S-M |
| 07 | Remove the support of the 0.1.0 image | contract | M |
| 08 | Remove the formats of pre-release CLIs | contract | M-L |
| 09 | State store: small simplifications | factorisation | S-M |
| 10 | Test support: one copy of each helper | tests | M |
| 11 | Tests of service, state and shared: redundancy, names, placement | tests | M-L |
| 12 | Tests of the CLI: redundancy, names, placement | tests | M-L |
| 13 | Tests of the widget: redundancy, names, two missing tests | tests | M |
| 14 | Service: one single-call core and composed configuration types | refactoring | M |
| 15 | Service: one turn-finish helper, shared route setup | refactoring | M |
| 16 | Widget: one turn transport for the element and the client | refactoring | M-L |
| 17 | CLI cards: one evaluation circuit, one validator, plain names | refactoring | M-L |
| 18 | CLI build: helpers out of the orchestrator, one check of a kept directory | refactoring | M-L |
| 19 | CLI eval: run logic out of the command files | refactoring | S-M |
| 20 | Annex: a restored configuration after an incomplete build | functional | M |
| 21 | Annex: small functional corrections | functional | M |

## Deliberately not retained

These were raised by an auditor and set aside after discussion. Do not reintroduce them in a task.

- Simplifying the turn lease's handling of a `finish` after a `release` (`service/src/state/holder.ts`):
  no caller produces it, but the gain is about twenty lines on the path that protects the ledger.
- Merging the "every provider exhausted" flag of `BudgetMirror` with `ProviderHealth`: touches the cost
  ceilings for an uncertain gain.
- Dropping the holder's `largerUsd` on the reservation, the seed re-check on a switch to degraded mode, and
  the second hash of `index.md` at startup: redundant today, cheap, and on protective paths.
- Writing each state store operation once for the memory and Convex stores: it would change how the memory
  store obtains atomicity. Only the admission result is shared (task 09).
- Moving `packages/shared/src/tools.ts` to the service; renaming the question-log value `error_refused`;
  renaming the tool error code `search_timeout` (the model sees it).
- Splitting `lifecycle.ts`, `phases.ts` or the `#project` method of `orchestrate.ts` for their size alone.
- Reshaping the validation layer's input so that the chat rewrite is a `regenerate` callback.
- Rewriting `scripts/readiness-check.mjs` on top of `@askfolio/shared`: its zero-dependency design stays.
- New test scenarios: combined journeys, a test tying the filter lists to `docs/04`, more direct tests of
  the client's `usage`. The only tests added are the two of task 13 and the unit-level tests that replace
  end-to-end duplicates (tasks 11 and 13).
- Restructuring `docs/07` and `docs/12` around a single owner of each procedure; removing the default
  columns that `docs/03` section 10 and D9 repeat from `docs/10`.
- Functional findings judged not plausible in this product's real use: a wrong PDF sent during the few
  milliseconds of the signature check; counter increments merged by `max` at a state store switch (the
  written contract of `docs/05` section 8.2); a deterministic check that the job-offer report repeats every
  requirement of phase A.

## Deferred, with their condition

- **Owner's limits in `cardKey` only when non-empty** (`packages/cli/src/cards/card-key.ts`, `ownerLimit`;
  `docs/04` sections 6.1 and 6.6). The condition only preserves the hash a version-4 CLI computed. Removing
  it makes every card stale, so it goes with the next card prompt version bump, which does that anyway.
- **The sentence of `docs/05` about older `long_inline_code` rows** (section 5, "an older row that holds
  `long_inline_code` may record a span of 21 to 40 characters"): removable once the question-log rows written
  before 2026-11-30 have left with retention.
- **`scripts/dev/state-smoke.mjs` and `scripts/dev/sse-client.mjs`**: they work and no document names them.
  The owner either documents them or deletes them; no task decides.
- **Rule 12 of `AGENTS.md` and `ASKFOLIO_MAX_TURN_COST_USD`**: whether the per-question spend net is one of
  the protected ceilings is not said. The owner's word is needed before the rule is reworded.
