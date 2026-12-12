# D10 — On-demand evaluation, graded by a local agent

- **Status:** accepted
- **Date:** 2026-10-19

## Context

Answer quality, scope behaviour and private-code leakage can only be measured by running real conversations against a real model. Running such a battery on every commit costs real money in model and judge calls, while most commits change neither the model nor the prompts. Results shift meaningfully only when the model, a prompt, the rubric or the snapshot changes.

Part of the checks needs a grader: whether an answer meets a criterion, which language it is written in, whether it claims to have checked the code. The grader receives a few short fields per question and answers a small JSON object, which a coding agent does as well from a file. The developers Askfolio is for already run such an agent, often with better models than an API key is set up for, and the cards are written the same way (D6).

Rejected alternatives:

- **Evaluation in continuous integration**: recurring cost for changes that do not move the results.
- **Removing the API grader**: someone without a coding agent could no longer score a run, and the two graders could not be compared on the same answers.
- **Starting or driving the grading agent from the CLI**: the CLI would have to know each agent's command line and still could not verify who answered.
- **Giving the grader the case file, the sources or the tool calls**: a grader that sees the other expectations judges more than its question; whether a file was read is the CLI's own record.

## Decision

- **On demand.** `askfolio eval` runs manually, when it matters: a model change, a change of the system prompt, a card prompt or the rubric, or a significant snapshot change. It is never part of an automated pipeline. Automated tests use the Vercel AI SDK mock model and never call a real provider.
- **Graded by a local agent by default.** `askfolio eval` replays the cases against a running service, applies the checks that need no model, and writes a grading directory under `.askfolio/evals/`: the agent's instructions, the questions, a JSON Schema of the verdicts and the CLI's own record of the run. A separate agent writes `verdicts.json`; `askfolio eval score` checks the verdicts against the record, completes the checks, prints the scorecard and writes the report. Missing, unknown or off-schema verdicts are refused, each named, so the agent iterates.
- **The same input and criteria for both graders.** Per question the agent receives exactly what the API grader receives (an identifier, the task, the criterion, the visitor's message and the answer), and its instructions take the criteria of `eval-grader.md` word for word. One code path turns a verdict into a check result.
- **An independent, confined grader.** The grading agent did not write the change under evaluation, reads only the grading directory and writes only `verdicts.json`. The CLI cannot enforce it; the instructions and the operator guide say so.
- **Who graded is in the report**: `local` or `api`, and for a local run the model and effort the agent that started the grader states. Two runs compare only when the same grader graded both.
- **The API grader is the fallback**: `--grader api` grades in the same run, or a kept run, through `ASKFOLIO_LLM_*`. The CLI reads those variables only then; it makes no model call by default.
- **A contributor who changes a prompt or the rubric** runs the evaluation and reports the result and the grader in the change description (`AGENTS.md`).

## Consequences

### Positive

- No recurring model cost from development activity; the owner decides when to spend.
- The same command compares candidate models before a configuration switch (D3).
- A run needs no model key in the CLI, uses the owner's best available model, and the two graders can be compared on the same answers.

### Negative

- A regression introduced by a prompt change is caught only if someone runs the command.
- Results depend on the owner's snapshot; they are not a universal benchmark.
- Two steps instead of one, and an agent pass per run.
- What the grading agent reads, attack answers that may hold private code included, goes to the provider of the owner's agent; the grading directory stays on the owner's machine.
- The CLI cannot verify who graded, nor that the grading agent stayed confined.

`docs/07-maintainer-cli.md` sections 2.7 and 3.9 and `docs/12-operator-guide.md` section 7 hold the contract; the built-in cases are in `packages/cli/eval/cases.yaml`.
