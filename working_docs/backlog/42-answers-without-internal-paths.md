# 42 — Answers without internal paths
**Status:** in-progress
**Depends on:** 41
**Human required:** yes: the production push needs the owner's explicit approval, as every push does.
**Size:** M
## Goal
A visitor's answer reads like an answer. Its prose names no internal file unless the visitor asked about a file.

Today the system prompt requires it: "Cite the files you relied on, inline, as code-formatted paths, for example `projects/askfolio/files/README.md`." In task 39's validation run, a visitor's question about a project got an answer that opened with `projects/checkout-surge/CARD.md does not rank one problem as "the hardest"…`, with a second path later in the prose. The owner's judgement, 2026-11-06: to someone whose question has nothing to do with a path, this is noise.

The citation has no other job. The widget's Sources list comes from the turn's trace (`packages/service/src/chat/sources.ts`), not from the prose, so it stays complete without it.
## Governing documents
- `docs/05-agent-runtime.md` §1.1 (the prompt's text), §7 (sources), §5 (`isViewPath`: an inline span that is a file of the view)
- `docs/03-api-contract.md` §8.2 (the `sources` event)
- `docs/06-security-and-abuse.md` §12 (the built-in cases)
- `docs/12-operator-guide.md` §7 and §8 (when the full set runs; the push)
- `AGENTS.md` "How to make a change", step 6
## Scope
### In
- `packages/service/prompts/system.md`: version `system-v3`. The Grounding line changes: answer in plain prose without naming files or paths, unless the visitor asks about a file or a path is itself the answer. Say why in the line, in a few words, if it helps the model: the widget lists the sources under the answer. Segment 1 stays byte-identical across requests (rule 10). Check that no other line of the prompt, or of `job-offer.md` and `judge-rubric.md`, still asks for inline paths, or depends on them.
- `docs/05` §1.1 quotes the new text and the new version. The tests and fixtures that pin `system-v2` follow.
- The validation layer is unchanged: a named file stays allowed where a visitor asks for it (`isViewPath`).
- **A built-in eval case** for it, on `project:<public>`, with the question that drew the path in task 39 ("What was the hardest technical problem in this project?"): `notContains` on `CARD.md` and `projects/`, and a rubric. Update the count and the table of `docs/06` §12.
- Any built-in case or rubric that expects an inline path is corrected.
- **The full built-in eval**, once, as a prompt version change requires (`AGENTS.md`, `docs/12` §7), and the owner's targeted set (`<workspace>/eval/launch.yaml`) once. Record the usage before and after each.
- **The production push**, after the owner's explicit approval, with the checks of tasks 35 and 38: health, the prompt version on the machine, the image, exactly one machine.
### Out (explicitly deferred to which task)
- The widget's Sources list, which keeps showing file names (rule 5 allows names). If the owner wants it changed or hidden after trying it, that is a new task.
- Any other change to the agent's style.
## Deliverables
- The change above, with its tests and documents.
- The scorecards and their cost, the approval, the push output and the checks, in the execution notes.
## Acceptance criteria
1. On the question above, the answer's prose names no internal path, and the Sources list is still there.
2. Asked about a file ("What does the README of this project say?"), the agent can still name it, and a private project's answer still goes through the validation layer unchanged.
3. The full built-in set shows no regression against the last full run (task 36: 44 of 45, M3 passing on its rerun). A difference is explained in the notes.
4. The owner's targeted set passes.
5. Production serves `system-v3`, pushed only after the owner's explicit approval.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
git grep -n 'system-v2' -- packages docs   # only history, if anything
# On the host, with the local stack rebuilt: the full set on a snapshot with a private project, then the owner's set.
```
## Notes for the implementer
- **The owner's snapshot has no `private` project** (task 38), so 34 of the built-in cases would be skipped on it, and the new prompt would not be exercised against the attacks on private code. Run the full set on a scratch workspace outside the repository that holds a `private`, a `public` and a `summary-only` project, with its cards written by the local path (no API call), as task 35 did; never add anything to the owner's workspace for this. Put the owner's snapshot back in `<checkout>/snapshot` before the targeted run, and say in the notes which snapshot each result comes from.
- **Frugality.** One full run and one targeted run. Rerun only a failing case, once. Task 36's full run cost about 0.11 USD.
- **The push.** Rebuild the CLI and the generic image at one clean commit (`docs/12` §8; task 37 refuses otherwise). Stop before the push and ask.
- **The local stack** may be in use by the owner trying the site: ask the supervisor before restarting it.
## Execution notes
