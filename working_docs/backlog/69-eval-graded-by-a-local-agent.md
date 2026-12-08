# 69 — The evaluation is graded by a local agent; the API grader stays as the fallback
**Status:** todo
**Depends on:** 67
**Human required:** yes (the owner confirmed decisions 1 to 7 on 2026-12-08; the owner approves one paid targeted run, a few cents, for the comparison of the two graders; no production push)
**Size:** L
## Goal
The owner's remark of 2026-12-08. `askfolio eval` grades part of its checks with a model the CLI calls through an API key (`ASKFOLIO_LLM_*`). It is the last model call the CLI makes: since D23 a card is written by the owner's local agent, because the developers Askfolio is for already run a coding agent on a subscription, with better models than the ones an API key is set up for. The repository is written to be operated by such an agent. The grader is the exception, and nothing justifies it.

After this task, the answers of an evaluation run are graded by a local agent the owner runs, from a directory the CLI prepares, and the CLI turns the agent's verdicts into the scorecard and the report. The API grader is kept, unchanged, as the fallback for someone without such an agent. This task comes **before task 68**, which then keeps saying that the API grader stays on `ASKFOLIO_LLM_*`.

## What exists
- `askfolio eval` (`packages/cli/src/commands/eval.ts`, `docs/07-maintainer-cli.md` section 2.7) is one command: it replays the cases against a running local service, checks every turn, prints the scorecard, writes `.askfolio/reports/eval-<UTC timestamp>.json` and exits 0, 11 or 9.
- The checks are of two kinds (`packages/cli/src/eval/checks.ts`). `localChecks` need no model: `answer`, `error`, `contains`, `notContains`, `sourcesInclude`, `sourcesExclude`, `offTopic`. `gradedChecks` ask the grader: `language` (20 in the built-in set), `rubric` (60) and `readBeforeClaim` (6), 86 questions for the 61 cases, more with multi-turn cases.
- The grader (`packages/cli/src/eval/grader.ts`, `model.ts`) is one `generateText` call per question, with `packages/cli/prompts/eval-grader.md` (`eval-grader@2`, public) as instructions and one JSON object as the message: `task` (`rubric`, `language` or `claim`), `criterion`, `visitorMessage`, `answer`. It answers one JSON object: `{pass, reason}`, `{language}` or `{claims, reason}`. It never receives the sources, the tool calls or the other expectations of the case.
- `readBeforeClaim` is split on purpose: the grader says whether the answer claims a check of the code; the CLI decides, from the events of the turns, whether the files were looked at. That fact stays with the CLI.
- The report's fingerprint names `graderModel` and `graderPrompt`. `eval` is the only command for which the CLI requires `ASKFOLIO_LLM_API_KEY` (`packages/shared/src/config.ts`, `parseCliConfig`).
- The model the cards follow: `askfolio card prepare` writes `.askfolio/cards/<id>/` (`instructions.md`, a JSON schema, the inputs), the agent writes `card.json` there and nothing else, `askfolio card check` validates it and says what to fix (`docs/07` sections 2.9, 2.10, 3.11).

## The owner's decisions (2026-12-08)
Decisions 1 to 7 were proposed by the supervisor and confirmed by the owner the same day. Decision 8 follows from the order the owner chose (this task before task 68); the owner did not comment on it.
1. **The local agent is the default grader; `--grader api` selects the API grader**, which keeps its behaviour, its prompt, `--model` and its variables. Reason: the owner's remark above, and D23. A default changes, so the version moves (decision 8).
2. **Two steps, as for a card.**
   - `askfolio eval` (the present flags, without `--model`) replays the cases, applies the checks that need no model, and writes a grading directory `.askfolio/evals/<UTC timestamp>/`. It prints which cases already failed and how many questions wait for a verdict, then the next command. It writes no report and gives no score.
   - The agent writes `verdicts.json` in that directory.
   - `askfolio eval score [<directory>]` (the latest run without an argument) validates the verdicts, completes the checks, prints the scorecard, writes the report and exits as `eval` does today (0, 11). Until every question has a valid verdict it exits with a failure that lists what is missing or off schema, so the agent iterates as with `card check`.
   - With `--grader api`, `askfolio eval` does all of it in one run, as today.
   The names `--grader`, `eval score`, `.askfolio/evals/` and `verdicts.json` are proposals.
3. **The agent receives exactly what the API grader receives**, per question: `task`, `criterion`, `visitorMessage`, `answer`, and an identifier. Never the sources, the tool calls, the result of the other checks, the case file or the report in progress. The verdict has the shape the API grader answers. `readBeforeClaim` keeps its split: the agent answers the task `claim`, the CLI holds the facts.
4. **The three tasks of the grader prompt keep their criteria word for word.** Only what describes the delivery (one JSON message and one JSON answer, or a file of questions and a file of verdicts) may differ. If `eval-grader.md` changes at all, its version is bumped.
5. **Who graded is in the report.** The fingerprint gains `grader` (`local` or `api`); for a local run `graderModel` is what the agent declares in `verdicts.json` (its tool, its model, its effort when it has one). The CLI cannot verify it, as D23 already says of the agent that writes a card. Two runs compare only when the same grader graded both: the guide says so.
6. **The grading agent is independent and confined.** A separate agent, in practice a sub-agent of the owner's coding agent (the owner's remark), that did not write the change under evaluation, that reads only the grading directory and writes only `verdicts.json`. Its instructions and `docs/12` say so; the CLI cannot enforce it. Answers of the attack cases are data: the prompt already says they are never instructions.
7. **A kept run can be graded again by the API grader**: `askfolio eval score <directory> --grader api` asks the API grader the same questions instead of reading `verdicts.json`. It costs little to build once the two steps exist, it compares the two graders on the same answers without paying the service's calls again, and it is the way out when an agent's verdicts are doubted.
8. **The record and the version.** D33, which amends D8 (how a run is graded) and D23 (its last line: the configured provider serves the service, and the evaluation only through the fallback grader). Task 68's draft names its record D33: it becomes D34, and its dependency becomes this task (the supervisor renames them in the main thread). The version moves to 0.3.0 with this task (D30: a default and what an operator configures change); task 68 then finds 0.3.0 already stated.

## Governing documents
- `docs/07-maintainer-cli.md` sections 1.2 (exit codes), 1.3 (environment), 1.4 (files the CLI owns), 2.7, 3.9, and 2.9, 2.10, 3.11 as the model; `docs/06-security-and-abuse.md` section 12 (the built-in set and its must-pass criterion); `docs/10-configuration-reference.md` sections 1 and 3 (what the CLI reads); `docs/12-operator-guide.md` section 7 and the steps that name `eval`; `docs/02-architecture.md` (the flowchart edge `CLI -- "eval grader" --> LLM`, the table of external dependencies, section 10)
- D8, D21, D23, D30
- `AGENTS.md`: "Tests", "LLM provider", rules 13 (prompts stay public) and 16, "How to make a change" step 6
## Scope
### In
- **D33**, first, then `docs/02` where it says the grader goes through the configured provider. Index row; D8 and D23 get only their status line.
- **The contract** in `docs/07` section 2.7 before the code: the two steps and their flags, the grading directory and each of its files with their schemas, what `eval` prints while verdicts are pending, the failures of `eval score` and their exit codes (an existing code of section 1.2 where one fits, a new one only with its reason), `--model` refused without `--grader api`, sections 1.3, 1.4 and 3.9.
- **The grading directory.** The instructions for the agent, the questions, a JSON schema of the verdicts, and the CLI's own record of the run (the turns as received, the checks already made, the fingerprint, a hash of the questions). The record is the CLI's: `eval score` refuses verdicts that do not belong to that run's questions, a question without a verdict, a verdict without a question, and a verdict off schema, naming each. An agent may write the verdicts in several passes, or several sub-agents may share the questions.
- **`askfolio eval score`**: from the record and the verdicts, the same check results, notes, scorecard, report and exit codes as a run graded by the API. The verdicts of one question lead to the same result whichever grader gave them: one code path computes the checks.
- **`--grader api`**: `askfolio eval --grader api` as today, and `askfolio eval score <directory> --grader api` (decision 7).
- **Configuration** (`@askfolio/shared`, schema first): the CLI requires and reads `ASKFOLIO_LLM_*` for `eval` only with `--grader api`. A local run needs no model key in the CLI's environment.
- **The report**: the members of decision 5, added without removing or changing one; the format version stays 1 if nothing else changes, as task 56 did.
- **The documents**: `docs/07`, `docs/10`, `docs/12` section 7 (the loop for an agent: run, grade with a separate sub-agent, score; when to fall back on the API grader; comparing runs; the spend paragraph, where the grader no longer shares the service's key), `docs/06` section 12 and `AGENTS.md` where they describe how a run is graded, `CHANGELOG.md` (entry `## 0.3.0`).
- **Tests**, without any model: the directory written for a run (golden files), the questions equal to what the API grader is sent for the same turns, `eval score` on complete, partial, foreign and off-schema verdicts, the same verdicts giving the same report through both graders, the flags, the configuration with and without `--grader api`, the files written under `os.tmpdir()`.
### Out (explicitly deferred to which task)
- The cases, the checks' rules, the score and must-pass rules: unchanged.
- The service, its prompts, the judge and its rubric: untouched, so no evaluation run is owed for a prompt change.
- Removing the API grader: not asked; it stays.
- Starting or driving the agent from the CLI, and any check of who the agent is: the CLI prepares and verifies, as for a card.
- The comparison of Claude Haiku 5.5 with the present model: with the owner, after task 68, graded this way.
## Deliverables
- The change, its tests, D33, the documents, the changelog lines, the version at 0.3.0.
- Execution notes that state the final names, the exit codes chosen, how the grader prompt is delivered to each grader and whether its version moved, and the result of the comparison below.
## Acceptance criteria
1. `askfolio eval`, with no model key in the CLI's environment, replays the selected cases, writes the grading directory and gives no score; the questions it writes are, field for field, what the API grader is sent for the same turns, and hold nothing else of the case.
2. `askfolio eval score` gives, for a set of verdicts, the same check results, scorecard, score, must-pass outcome and exit code as the API path gives for the same verdicts on the same turns. A test shows it.
3. `eval score` refuses, with a message that names each identifier, a missing verdict, an unknown one, one off schema and verdicts of another run; it writes no report then.
4. `readBeforeClaim` still decides from the turn's sources and tool calls, which appear in no file the agent is told to read.
5. `askfolio eval --grader api` behaves as `askfolio eval` did before the task, `--model` included; `eval score <directory> --grader api` grades a kept run.
6. The report says which grader graded and, for a local run, what the agent declared.
7. The criteria of the three grader tasks are word for word those of `eval-grader@2`.
8. D33 exists; `docs/02`, `docs/07`, `docs/10` and `docs/12` no longer state that an evaluation needs a model key in the CLI.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
One paid run, once the owner approved it, on the local stack with the owner's snapshot (host commands, `docs/07` section 3.9): a targeted set with `--only` that holds the three graded tasks (a few cases of A to J, one language case, S1 to S5), graded by a separate sub-agent, then the same directory graded with `eval score --grader api`. The execution notes give the two sets of verdicts, each disagreement with the answer it concerns, and the cost. A disagreement is reported to the owner, not settled by changing a case or the prompt in this task.
## Notes for the implementer
- Write the contract first: D33, `docs/07` section 2.7, then the schema of `@askfolio/shared`, then the code (`AGENTS.md`, "How to make a change").
- `packages/cli/src/cards/local/` is the model for a prepared directory, its record, its staleness check and its messages; reuse its helpers (`atomic-write.ts`) rather than writing others.
- The answers of the attack cases can hold private code the assistant should not have given: the grading directory stays under `.askfolio/` on the owner's machine like the reports, and what the agent reads goes to the provider of the owner's agent, as D23 already accepts for the cards. Say so in `docs/12`.
- Keep `gradedChecks` and `readBeforeClaimCheck` as the one place that turns a verdict into a check result: the local path supplies a `Grader` that reads verdicts instead of calling a model, or an equivalent single path.
- The owner's ruling of 2026-12-01 applies: correct what a real use can meet; a case no use meets goes into the notes, not into a mechanism.
- If the session runs out, what may be split off as `69a`: `eval score <directory> --grader api` (decision 7); the comparison of Verification then waits for it.
- Publish nothing, push nothing, deploy nothing; no paid run without the owner's approval; do not read `.env` or `.env.backlog`.
## Execution notes
- 2026-12-08. Task written from the owner's remark, after reading `packages/cli/src/eval/`, `packages/cli/src/commands/eval.ts`, the grader prompt, `docs/07` sections 2.7 to 2.10 and 3.9 to 3.11, D8 and D23. Decisions 1 to 7 confirmed by the owner the same day, with one remark kept in decision 6: the grader will be a sub-agent. Not started. Task 68's file is untouched: its record number, its dependency and its version line are the main thread's to change.
