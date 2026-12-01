# D11 — Judge: OpenAI Decisions API with a rich rubric

- **Status:** accepted, amended by D27 (the rubric states the intent of the check) and by D28 (a judge failure ends the turn with an error, not with the fixed refusal)
- **Date:** 2026-10-20

## Context

D6 left the judge open between the OpenAI Decisions API, Jev and an LLM with structured output. Research report 07 verified both decision models. The Decisions API has been in public beta since 2026-10-06, with general availability announced; it offers a single model, `gpt-6-luna`, at 0.10 USD per million input tokens with free output, and EEA data residency for eligible customers. Jev (TypeSafe AI) is cheaper at 0.042 USD per million input tokens but is hosted in the United States with no in-region routing. The report also listed evasions that a plain "is there code?" question misses: copies disguised by renaming identifiers, encoding, spelling out, and line-by-line pseudo-code. A deterministic fingerprint filter was proposed to catch verbatim copies; it would need private-corpus indexes and still miss paraphrase.

## Decision

The judge is the OpenAI Decisions API with `gpt-6-luna`. It receives the candidate answer as data with a fixed, versioned rubric, never the snapshot. The rubric asks for more than the presence of code: it rejects raw code and disguised reconstructions of code, including renamed identifiers, encodings, spelled-out code and line-by-line pseudo-code. Jev is not used. No fingerprint filter is built; its purpose is covered by the rubric. The rubric lives in `packages/service/prompts/` and its version is recorded in the question log.

## Consequences

### Positive

- One judge call covers both verbatim and disguised leakage, with no per-repository index.
- Judge cost is marginal at portfolio traffic.
- The judge never sees snapshot content, which limits what it can leak.
- The judge fails closed: an error or an unreachable judge replaces the answer with a fixed refusal, never an unchecked answer.

### Negative

- The judge is an LLM: it can be wrong or manipulated, and structural gaps remain (prose description of logic, assembly across sessions). The owner accepts this risk.
- The API is young; price and availability must be re-checked at implementation time.
- `ASKFOLIO_JUDGE_API_KEY` is mandatory as soon as the snapshot contains a `private` project; the service refuses to load such a snapshot without it (`docs/02-architecture.md` section 5.3).

### Follow-ups

- `docs/05-agent-runtime.md` contains the rubric text and the verdict handling.
- D14 fixes the absence of a fallback judge in V1.
