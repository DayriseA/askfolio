# D33 — The evaluation is graded by a local agent; the API grader stays as the fallback

- **Status:** accepted
- **Date:** 2026-12-08
- **Amends:** D8 (how a run of `askfolio eval` is graded) and D23 (its last line: what the configured provider serves)

## Context

`askfolio eval` grades part of its checks with a model: whether an answer meets a rubric, which language it is written in, and whether it claims to have checked the code. Since D23 this grader is the last model call the CLI makes, through `ASKFOLIO_LLM_*`. A card, by contrast, is written by the owner's local agent, because the developers Askfolio is for already run a coding agent on a subscription, with better models than the one an API key is usually set up for, and the repository is written to be operated by such an agent. Nothing justifies the exception: the grader receives four short fields per question and answers a small JSON object, which an agent does as well from a file.

Rejected alternatives:

- **Removing the API grader.** Someone without a coding agent could no longer score a run, and the two graders could not be compared on the same answers.
- **Starting or driving the agent from the CLI.** The CLI would have to know each agent's command line and could still not verify who answered; for the cards the CLI prepares and verifies, and the same split serves here.
- **Giving the agent the case file, the sources or the tool calls.** A grader that sees the other expectations judges more than its question, and `readBeforeClaim` already keeps the fact of a read with the CLI (D26).

## Decision

- **The local agent is the default grader.** `askfolio eval` replays the cases, applies the checks that need no model, and writes a grading directory under `.askfolio/evals/`: the agent's instructions, the questions, a JSON schema of the verdicts, and the CLI's own record of the run. It gives no score. A separate agent writes `verdicts.json` there; `askfolio eval score` checks the verdicts against the record, completes the checks, prints the scorecard, writes the report and exits as the evaluation did before. Missing, unknown or off-schema verdicts, or verdicts of another run, are refused with each identifier named, so the agent iterates as with `card check`.
- **The agent receives exactly what the API grader receives**, per question: an identifier, `task`, `criterion`, `visitorMessage` and `answer`. Its verdict has the shape the API grader answers. One code path turns a verdict into a check result, whichever grader gave it.
- **The criteria stay word for word.** The instructions of the local agent take the three tasks and the paragraph on data from `eval-grader.md`; only the delivery differs (a file of questions and a file of verdicts instead of one JSON message and one JSON answer).
- **The grading agent is independent and confined**: it did not write the change under evaluation, reads only the grading directory and writes only `verdicts.json`. The instructions and the operator guide say so; the CLI cannot enforce it, as D23 says of the agent that writes a card.
- **Who graded is in the report**: `grader` (`local` or `api`) and, for a local run, the model and reasoning effort the agent that started the grading agent states in `verdicts.json`: those it started it with, as given to its harness. The grading agent does not state them, since it may not know them. The CLI cannot verify the statement. Two runs compare only when the same grader graded both.
- **The API grader is the fallback**, unchanged: `askfolio eval --grader api` grades in the same run with `eval-grader.md`, `--model` and `ASKFOLIO_LLM_*`, and `askfolio eval score <directory> --grader api` grades a kept run with it. The CLI reads `ASKFOLIO_LLM_*` only with `--grader api`.
- The configured LLM provider serves the service, and the evaluation only through the fallback grader. This replaces the last line of D23's decision.

## Consequences

### Positive

- A run needs no model key in the CLI: the CLI makes no model call by default.
- The grading uses the owner's best available model, and the two graders can be compared on the same answers without paying the service's calls twice.

### Negative

- Two steps instead of one, and an agent pass per run.
- The answers of the attack cases may hold private code the assistant should not have given; what the grading agent reads goes to the provider of the owner's agent, as D23 already accepts for the cards. The grading directory stays under `.askfolio/` on the owner's machine, like the reports.
- The CLI cannot verify who graded, which is the statement of the agent that started the grading agent, nor that the grading agent stayed confined.

### Follow-ups

- `docs/02-architecture.md` (the flowchart edge of the grader, the table of external dependencies); `docs/07-maintainer-cli.md` sections 1.2, 1.3, 1.4, 2.7 and 3.9; `docs/06-security-and-abuse.md` section 12; `docs/10-configuration-reference.md` sections 1 and 3; `docs/12-operator-guide.md` section 7; `AGENTS.md`; `CHANGELOG.md`, version 0.3.0 (D30: a default and what an operator configures change).
