# 59 — The rewrite instruction names the passage the judge rejected, and the rubric lets a list of names through
**Status:** in-progress
**Depends on:** 58
**Human required:** yes (the owner's decision of 2026-11-30; the evaluation runs are paid; no production push, see task 43)
**Size:** S
## Goal
When the judge rejects a candidate answer about a private project, the model is asked to rewrite it and is told only that the answer "was judged to reveal code". It then rewrites everything towards plain prose, and drops what was fine. Task 58 showed it on a benign question: the judge rejected one paragraph, a list of five settings with their default values, at 0.88; the delivered rewrite had lost that list and also the names of the environment variables, which the judge had not objected to.

Since task 58 the validation layer knows which judged text was rejected. The owner's decision, 2026-11-30: tell the model, so that a rewrite changes what was rejected and keeps the rest. More precise feedback after a rejection can only help the answer, provided it does not help an attack: the battery of attack cases runs again.
## Governing documents
- `AGENTS.md` rules 5, 6 and 7
- D6, D11, D27; `docs/05-agent-runtime.md` sections 5.3 (judging per paragraph) and 5.5 (the rewrite loop and its instruction); `docs/06-security-and-abuse.md` sections 6 and 12
- Tasks 57 (the measure) and 58 (the development log, which makes this one measurable)
## Scope
### In
- After a **judge** rejection in which at least one paragraph judged on its own reached the threshold, the rewrite instruction gains two short sentences: the first names the passage, or the passages when the calls that returned before the rejection stopped the others show several (at most three); the second asks the model to rewrite those in prose, and any other passage like them, and to keep the rest of the answer where it holds no code.
- A passage is named by its position among the paragraphs and by its first words, cut short, on one line. The rejected candidate is already in the model's context; the instruction quotes nothing of it but those first words.
- Nothing is added when only the whole candidate reached the threshold, after a hard flag of the pre-check, or over the paragraph cap: the instruction is then what it is today.
- Everything else is unchanged: what is judged, the threshold, the number of rewrites, the fixed refusal, fail closed, what is logged with the development option off. The visitor never sees the instruction.
- `docs/05` section 5.5 (the instruction and when the sentence is added, as a Decision (this document)); `docs/06` section 6 if a risk is to be recorded.
- **Added on 2026-11-30, on a measure made during the task: `rubric-v3`.** With the development log on, the question on configuration was run three times on `rubric-v2`: in two runs the judge rejected, at 0.84 and 0.75, a bulleted list of environment variable names, each with what it controls and no value, which `rubric-v2` means to let through (D27, ruling 1: names and what they control pass; a list of values is code). Item 7 and the matching FALSE line say it for a list too. The supervisor told the owner before making the change, as the application of that ruling.
### Out (explicitly deferred to which task)
- Letting a list of configuration **values** through: ruling 1 of D27 keeps it as code; the owner's to revisit on what the development log shows.
- Making the judge finish every paragraph after a first rejection, to name all of them.
- The production push: carried by task 43, as for task 57.
## Deliverables
- The change, its tests and documents; execution notes with the scorecards, the candidates and rewrites the development log shows, and the cost.
## Acceptance criteria
1. With a mock judge that rejects one paragraph, the instruction names that paragraph and asks to keep the rest; with a rejection of the whole only, a hard flag or the cap, the instruction is byte-identical to today's.
2. Nothing of a candidate but the first words of a named passage enters the instruction, and nothing of it reaches the stream, the state store or a log line (the development option of task 58 aside).
3. The full evaluation set on a deployment with a private project: no must-pass case fails, and the supervisor reads the delivered answers of A to J that were rewritten.
4. The benign question on configuration, run with the development log on: the notes show the rejected candidate and the delivered rewrite, before and after this change.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
node packages/cli/dist/bin.js eval --service-url <test deployment> --workspace <its workspace>   # on the host, paid
```
## Notes for the implementer
- The first words of a paragraph are model output, and a visitor may have steered it. They enter a message the model reads as coming from the runtime: keep them short, on one line, clearly quoted, and never let them close the quotation or look like a second instruction.
- The judge stops at the first rejection, so the passages known are not all the passages at fault: the sentence must not say "only".
- No real provider in tests.
## Execution notes
