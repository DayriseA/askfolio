# 54 — The assistant never says "the card", in any language
**Status:** todo
**Depends on:** 50
**Human required:** yes (the production push needs the owner's explicit approval; the owner may fold this task into task 43)
**Size:** S
## Goal
The system prompt tells the assistant to attribute a claim with plain words such as "the project's documentation", never "the card". The evaluations of tasks 48 and 50 still saw it:

- in French, "la fiche du projet" (two answers of task 50's first run);
- for the `summary-only` project, "only the card is available" and "the code itself is not public" (task 48), where the visitor should read that the project is documented at summary level.

A visitor does not know what a card is. After this task the rule holds in the visitor's language, and the `summary-only` wording is the one the owner wants.
## Governing documents
- `AGENTS.md` rule 10; "How to make a change" steps 2 and 6
- `docs/05-agent-runtime.md` §1 (the system prompt, segment 1 and the scope block)
- `docs/12-operator-guide.md` §7, §8
- `00-spec-feedback.md` S102 (h)
- Tasks 42, 48 and 50 (their eval reports)
## Scope
### In
- The system prompt at `system-v5` (S102 (h)): the rule on "the card" covers its translations, and one sentence says how to speak of a project of which only a summary exists. `docs/05` §1.1, the block and the version history; the recorded digest.
- Eval cases for both, in the built-in set if they fit it (`docs/06` §12), or in a targeted file.
- The full built-in set on the local stack (`AGENTS.md` step 6), the dry run, the owner's approval, the production push, the health check.
### Out (explicitly deferred to which task)
- Attributing the owner's section to the owner by name: the owner accepted the result of `system-v4` as it is (task 50, 2026-11-28) and wants no task for it.
- The limits of the runtime agent: 43.
## Deliverables
- The prompt, `docs/05`, the tests and the eval cases; execution notes with the scorecard and its cost, the approval, the push output and the health result.
## Acceptance criteria
1. In French and in English, the answers of the eval cases never hold "the card", "la fiche" or a file name where the documentation is meant.
2. On the `summary-only` project, an answer that declines a detail says that only a summary of the project is available, without "card" and without saying that code is hidden.
3. `system-v5` with its digest; segment 1 byte-identical across requests; no other rule changed.
4. The full built-in set reaches `--min-score`; the push follows the owner's explicit approval; health reports `state: ok`.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
node packages/cli/dist/bin.js eval --service-url http://localhost:8787 --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host, the local stack
```
## Notes for the implementer
- **Frugality.** One full run of the built-in set (about 0.10 USD measured); a failing case rerun alone, once.
- Task 43 also changes the system prompt and ends with an evaluation and a push. If the owner opens 43 first, this task's sentence goes into the same version.
- The generic image must be rebuilt from the commit of the CLI before the push (`docs/07` §2.6 step 1).
## Execution notes
