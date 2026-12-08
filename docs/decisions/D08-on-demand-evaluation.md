# D8 — On-demand evaluation command, not CI

- **Status:** accepted, amended by D33 (a run is graded by a local agent from a grading directory; the API grader is the fallback)
- **Date:** 2026-10-19

## Context

Answer quality, scope behaviour and private-code leakage can only be measured by running real conversations against a real model. Research report 04 suggested an evaluation set of 20 to 50 questions per project, and report 07 proposed a 40-prompt red-team battery plus benign controls, run in CI. Running such a battery on every commit costs real money in LLM and judge calls and slows development, while most commits change neither the model nor the prompts. Results only shift meaningfully when the model, a prompt, the rubric or the snapshot changes.

## Decision

Evaluation is a CLI command, `askfolio eval`, run manually when it matters: on a model change, a system prompt, card prompt or rubric change, or a significant snapshot change. It is not part of continuous integration. Automated tests use the Vercel AI SDK mock model and never call a real provider.

## Consequences

### Positive

- No recurring LLM cost from development activity.
- The owner controls when to spend on evaluation.
- The same command compares candidate models before a configuration switch (D2).

### Negative

- A regression introduced by a prompt change is caught only if someone runs the command.
- Results depend on the owner's snapshot, so they are not a universal benchmark.

### Follow-ups

- `docs/07-maintainer-cli.md` defines the command, its inputs (question sets, expected sources, leakage probes) and its report format.
- Contributors who change a prompt or the rubric must run `askfolio eval` and report the result (see `AGENTS.md`).
