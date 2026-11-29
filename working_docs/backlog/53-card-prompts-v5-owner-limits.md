# 53 — Card prompts, version 5: what the owner does not want named, and the date of the last commit
**Status:** in-progress
**Depends on:** 51
**Human required:** yes (the owner approved D25 and the names of the two keys on 2026-11-29; the production push at the end needs their explicit approval)
**Size:** L
## Goal
Two things the sessions of task 50 could not tell a card writer properly, both of which need a new version of the card prompts, so they are done once:

1. **An owner's limit on what a card may name.** For `social-media-coach` the owner decided that the card names no company, brand or domain of the product, its publisher or the client. That decision lives in a comment of `askfolio.yaml`, which no writer reads. In task 50 the operator carried it in the writer's brief and searched the card by hand after each write, and the guide now says to do so (`docs/12` §4.3), against its own rule that a brief is not a source. A key of the manifest should carry the limit to the writer, and the CLI should check what a program can check.
2. **The date of the last commit in the owner's section.** Rule 9 of the card prompts tells the writer not to repeat the date of `committedAt`; rule 8 lets the owner's section state the dates of the owner's inputs. A period the owner states often ends on the day of the last commit (three cards of task 50). The writers kept it and the check said nothing, but the two rules should not disagree.

A new prompt version makes every card stale once. This task also writes down, in the guide, how cards whose text does not change are put back after a version bump: tasks 48 and 50 each did it from the task file.
## Governing documents
- `AGENTS.md` rules 5, 8, 13, 16; "How to make a change" steps 2, 3 and 6
- D24, D21, D23; `docs/decisions/README.md`
- `docs/04-snapshot-and-manifest.md` §1, §6; `docs/07-maintainer-cli.md` §2.9, §2.10; `docs/12-operator-guide.md` §4, §7, §8
- `00-spec-feedback.md` S102 (e) to (g)
- Tasks 48 and 50 (the routine on the owner's workspace, its backup and its production runbook)
## Scope
### In
- **A decision record first** (D25, amends D24), approved by the owner: what the two keys of S102 (e) are, what the writer is told, what the CLI checks, and why this is not the deterministic check on names that D24 rejected (the owner declares the terms; the program does not guess what a name is).
- **The limit, as S102 (e) defines it:** the keys of a project's `card` in `askfolio.yaml`, their place in `input.json`, in the card's key and in the staleness message; the rule of the three card prompts (follow the owner's limits; never say that something is withheld); the check of `card check` and `build` on the rendered card and on the project's line of `index.md`; `docs/04` §1 and §6, `docs/07`, and `docs/12` §4.3, §4.5 and §4.6, where the limit leaves the writer's brief.
- **The date rule, as S102 (f) words it**, in the three card prompts.
- **Card prompts at version 5**, with their recorded digests.
- **`docs/12`: cards whose text does not change after a new prompt version** (S102 (g)): prepare, the kept card put back, check, independent review, and when that shortcut does not apply.
- **The owner's workspace:** the limit of `social-media-coach` moved from its comment into the new keys, with the owner; the six cards prepared again and put back unchanged, checked and reviewed; build; a targeted eval (`AGENTS.md` step 6); the dry run; the owner's approval; the production push; the health check.
### Out (explicitly deferred to which task)
- The system prompt: 54, done with this task. The evaluation of this task is then the full built-in set, run once for both, and the push ships both.
- Rewriting any card's text beyond what version 5 requires.
## Deliverables
- D25, the documents, code, prompts and tests; the owner's workspace under version 5; execution notes with the eval scorecard and its cost, the approval, the push output and the health result.
## Acceptance criteria
1. A project that declares terms its card must not hold fails `card check` and `build` when the rendered card or its line of `index.md` holds one, whatever its case, with a message naming the term's key and not the term's place in the files.
2. The writer of such a project finds the owner's limit in `input.json`, and the three prompts tell it what to do with it; the guide no longer puts a limit in the brief.
3. The two prompt rules on dates agree; a card whose owner's section states a period ending on the day of the last commit follows both.
4. The three card prompts are at version 5 with their digests; no other rule changed.
5. The owner's six cards are current under version 5, their text unchanged; the eval reaches `--min-score` or each failure is a residual risk the owner accepts; the push follows the owner's explicit approval, and health reports the new snapshot and `state: ok`.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
node packages/cli/dist/bin.js card check --all --json --workspace "$BACKLOG_OWNER_WORKSPACE"                   # on the host
node packages/cli/dist/bin.js build --workspace "$BACKLOG_OWNER_WORKSPACE"                                      # on the host
# Only after the owner's explicit approval:
CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host
```
## Notes for the implementer
- **Frugality.** No model call writes a card. One targeted eval run; a failing case rerun alone, once.
- **The terms an owner forbids are private.** They stay in the workspace and in the prepared directory; no message, report or snapshot file repeats one beyond what the owner needs to find it, and none enters this repository (tests use invented terms).
- **Done with task 54** (the owner, 2026-11-29): one evaluation and one production push for both.
- **May be split:** the code, prompts and documents first (53), the owner's workspace and the push second (53a).
## Execution notes
