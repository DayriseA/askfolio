# D14 — Judge fixed on the Decisions API in V1, no fallback

- **Status:** accepted (snapshot loading amended by D20)
- **Date:** 2026-10-20

## Context

D2 makes the main model a configuration choice. The question was whether the judge should get the same flexibility, with a generic fallback judge implemented through the OpenAI-compatible endpoint and structured output. The judge is a minor cost item (input-only pricing on short answers) and a security component: each additional implementation is another rubric to calibrate and evaluate. Provider flexibility matters for the main agent, where cost, quality and data policy differ a lot between models; it matters little for the judge.

## Decision

In V1, the judge is the OpenAI Decisions API only (D11). There is no fallback implementation and no setting that points the judge at another provider: its settings (`ASKFOLIO_JUDGE_API_KEY`, and the base URL, model, threshold and timeout listed in `docs/10-configuration-reference.md`) all target the Decisions API. A generic judge is a backlog item.

## Consequences

### Positive

- One judge integration to build, calibrate and evaluate.
- The rubric is tuned for one model, which makes evaluation results comparable over time.

### Negative

- Every deployment that serves `private` projects needs an OpenAI account and key.
- An outage of the Decisions API affects every answer that requires validation.

### Follow-ups

- The judge fails closed (`docs/05-agent-runtime.md` section 5.6): if it errors or is unreachable, the answer is replaced by the fixed refusal; no unchecked private-tier answer is ever sent (principle 4).
- A deployment with only `public` and `summary-only` projects never calls the judge, so `ASKFOLIO_JUDGE_API_KEY` is optional there. It is mandatory as soon as the snapshot contains a `private` project: the service refuses to load such a snapshot without it, fatally at startup, and at hot swap by keeping the previous version and logging the error (`docs/02-architecture.md` section 5.3, `docs/10-configuration-reference.md`).
- Backlog: generic fallback judge via the OpenAI-compatible endpoint.
